import path from "node:path";
import {
  canHaveModifiers,
  type Expression,
  forEachChild,
  getModifiers,
  isArrowFunction,
  isAsExpression,
  isBlock,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  isTypeAssertionExpression,
  isVariableStatement,
  type Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type Statement,
  SyntaxKind,
  type SourceFile as TypeScriptSourceFile,
} from "typescript";
import { getParsedSourceFile } from "../ast";
import type { AuditRule, AuditRuleResult } from "../audit";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import { getAstroSourceFiles } from "./astro-mounts";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";
import { fail, notApplicable, pass } from "./rule-result";
import {
  getProjectSourceFiles,
  getTextLineNumber,
  readProjectSourceFile,
  type SourceFile,
} from "./source-files";
import {
  findContentEntry,
  getTanstackMetaFiles,
  hasPresentField,
} from "./tanstack-head-meta";

type MetadataFieldState = "invalid" | "missing" | "unknown" | "valid";

interface MetadataExport {
  description: MetadataFieldState;
  file: SourceFile;
  line: number;
  title: MetadataFieldState;
}

type MetadataExportName = "generateMetadata" | "metadata";

interface MetadataResolutionContext {
  filesByPath: Map<string, SourceFile>;
  getParsedFile: (file: SourceFile) => TypeScriptSourceFile;
  project: ProjectDiscovery;
  resolver: ProjectModuleResolver;
}

interface BindingTarget {
  localName: string;
  moduleName?: string;
}

const APP_METADATA_FILE_PATTERN = /^(?:layout|page)\.[cm]?[jt]sx?$/;
const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const METADATA_EXPORT_NAMES: readonly MetadataExportName[] = [
  "metadata",
  "generateMetadata",
];
// Bounds re-export chains so an import cycle cannot recurse forever.
const MAX_REEXPORT_DEPTH = 8;
const INERTIA_HEAD_TITLE_PATTERN =
  /<Head\b(?:[^>]*\btitle\s*=|[\s\S]{0,600}?<title[\s>])/;
const HTML_TITLE_PATTERN = /<title>\s*[^<\s][^<]*<\/title>/i;
const HTML_DESCRIPTION_PATTERN =
  /<meta(?=[^>]*name=["']description["'])(?=[^>]*content=["'][^"']+["'])[^>]*>/i;
// Astro and JSX templates (Pages Router, Inertia) pass values as
// expressions: content={description}. An expression is present but unknown;
// `{undefined}`, `{null}`, and empty string expressions are not values.
const TEMPLATE_DESCRIPTION_PATTERN =
  /<meta(?=[^>]*name=["']description["'])(?=[^>]*content=(?:["'][^"']+["']|\{(?!\s*(?:undefined|null|"\s*"|'\s*'|`\s*`)\s*\})[^}]+\}))[^>]*>/i;

const parseSourceFile = (file: SourceFile): TypeScriptSourceFile =>
  getParsedSourceFile(file).sourceFile;

const hasExportModifier = (node: Node): boolean =>
  canHaveModifiers(node) &&
  Boolean(
    getModifiers(node)?.some(
      (modifier) => modifier.kind === SyntaxKind.ExportKeyword
    )
  );

const getPropertyName = (node: Node): string | null => {
  if (isIdentifier(node) || isStringLiteral(node)) {
    return node.text;
  }

  return null;
};

const unwrapExpression = (expression: Expression): Expression => {
  let currentExpression = expression;

  while (
    isAsExpression(currentExpression) ||
    isNonNullExpression(currentExpression) ||
    isParenthesizedExpression(currentExpression) ||
    isSatisfiesExpression(currentExpression) ||
    isTypeAssertionExpression(currentExpression)
  ) {
    currentExpression = currentExpression.expression;
  }

  return currentExpression;
};

const getAssignedFieldState = (
  expression: Expression,
  fieldName: string
): MetadataFieldState => {
  const value = unwrapExpression(expression);

  if (isStringLiteral(value) || isNoSubstitutionTemplateLiteral(value)) {
    return value.text.trim().length > 0 ? "valid" : "invalid";
  }

  if (
    value.kind === SyntaxKind.NullKeyword ||
    (isIdentifier(value) && value.text === "undefined")
  ) {
    return "invalid";
  }

  if (fieldName !== "title" || !isObjectLiteralExpression(value)) {
    return "unknown";
  }

  const defaultState = getObjectFieldState(value, "default");
  const absoluteState = getObjectFieldState(value, "absolute");

  if (defaultState === "valid" || absoluteState === "valid") {
    return "valid";
  }

  if (defaultState === "invalid" || absoluteState === "invalid") {
    return "invalid";
  }

  return "unknown";
};

const getPropertyFieldState = (
  property: ObjectLiteralElementLike,
  fieldName: string
): MetadataFieldState | null => {
  if (isShorthandPropertyAssignment(property)) {
    return property.name.text === fieldName ? "unknown" : null;
  }

  if (
    !isPropertyAssignment(property) ||
    getPropertyName(property.name) !== fieldName
  ) {
    return null;
  }

  return getAssignedFieldState(property.initializer, fieldName);
};

function getObjectFieldState(
  object: ObjectLiteralExpression,
  fieldName: string
): MetadataFieldState {
  const properties = Array.from(object.properties).reverse();

  for (const property of properties) {
    const state = getPropertyFieldState(property, fieldName);

    if (state) {
      return state;
    }

    if (isSpreadAssignment(property)) {
      return "unknown";
    }
  }

  return "missing";
}

const findReturnedObject = (node: Node): ObjectLiteralExpression | null => {
  let returnedObject: ObjectLiteralExpression | null = null;

  const visit = (currentNode: Node): void => {
    if (returnedObject) {
      return;
    }

    if (isReturnStatement(currentNode) && currentNode.expression) {
      const expression = unwrapExpression(currentNode.expression);

      if (isObjectLiteralExpression(expression)) {
        returnedObject = expression;
        return;
      }
    }

    forEachChild(currentNode, visit);
  };

  visit(node);
  return returnedObject;
};

const getMetadataObject = (node: Node): ObjectLiteralExpression | null => {
  if (isArrowFunction(node) && !isBlock(node.body)) {
    const body = unwrapExpression(node.body);

    if (isObjectLiteralExpression(body)) {
      return body;
    }
  }

  return findReturnedObject(node);
};

const createMetadataExport = (
  file: SourceFile,
  sourceFile: TypeScriptSourceFile,
  node: Node,
  object: ObjectLiteralExpression | null
): MetadataExport => ({
  description: object ? getObjectFieldState(object, "description") : "unknown",
  file,
  line:
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
    1,
  title: object ? getObjectFieldState(object, "title") : "unknown",
});

const getVariableMetadataObject = (
  statement: Statement
): ObjectLiteralExpression | null | undefined => {
  if (!isVariableStatement(statement)) {
    return;
  }

  for (const declaration of statement.declarationList.declarations) {
    if (!(isIdentifier(declaration.name) && declaration.initializer)) {
      continue;
    }

    if (declaration.name.text === "metadata") {
      const initializer = unwrapExpression(declaration.initializer);
      return isObjectLiteralExpression(initializer) ? initializer : null;
    }

    if (declaration.name.text === "generateMetadata") {
      return getMetadataObject(declaration.initializer);
    }
  }
};

const getStatementMetadataObject = (
  statement: Statement
): ObjectLiteralExpression | null | undefined => {
  if (!hasExportModifier(statement)) {
    return;
  }

  if (
    isFunctionDeclaration(statement) &&
    statement.name?.text === "generateMetadata"
  ) {
    return getMetadataObject(statement);
  }

  return getVariableMetadataObject(statement);
};

/**
 * Reads the metadata object that a binding named `localName` declares in one
 * statement. `undefined` means the statement does not declare the binding;
 * `null` means it does, but its value cannot be read statically.
 */
const getBindingMetadataObject = (
  statement: Statement,
  localName: string,
  exportName: MetadataExportName
): ObjectLiteralExpression | null | undefined => {
  if (isFunctionDeclaration(statement) && statement.name?.text === localName) {
    return exportName === "generateMetadata"
      ? getMetadataObject(statement)
      : null;
  }

  if (!isVariableStatement(statement)) {
    return;
  }

  for (const declaration of statement.declarationList.declarations) {
    if (
      !(isIdentifier(declaration.name) && declaration.name.text === localName)
    ) {
      continue;
    }

    if (!declaration.initializer) {
      return null;
    }

    if (exportName === "generateMetadata") {
      return getMetadataObject(declaration.initializer);
    }

    const initializer = unwrapExpression(declaration.initializer);
    return isObjectLiteralExpression(initializer) ? initializer : null;
  }
};

/** Finds the binding an `export { … }` statement publishes as `exportedName`. */
const getExportSpecifierTarget = (
  statement: Statement,
  exportedName: string
): BindingTarget | undefined => {
  if (
    !(
      isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.exportClause &&
      isNamedExports(statement.exportClause)
    )
  ) {
    return;
  }

  const element = statement.exportClause.elements.find(
    (candidate) =>
      !candidate.isTypeOnly && getPropertyName(candidate.name) === exportedName
  );
  const localName = element
    ? getPropertyName(element.propertyName ?? element.name)
    : null;

  if (!localName) {
    return;
  }

  return {
    localName,
    moduleName:
      statement.moduleSpecifier && isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined,
  };
};

/** Finds the module and imported name behind a named import binding. */
const getNamedImportTarget = (
  statement: Statement,
  localName: string
): Required<BindingTarget> | undefined => {
  if (
    !(
      isImportDeclaration(statement) &&
      isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause &&
      !statement.importClause.isTypeOnly &&
      statement.importClause.namedBindings &&
      isNamedImports(statement.importClause.namedBindings)
    )
  ) {
    return;
  }

  const element = statement.importClause.namedBindings.elements.find(
    (candidate) => !candidate.isTypeOnly && candidate.name.text === localName
  );
  const importedName = element
    ? getPropertyName(element.propertyName ?? element.name)
    : null;

  return importedName
    ? { localName: importedName, moduleName: statement.moduleSpecifier.text }
    : undefined;
};

/**
 * Follows a re-exported or imported binding into the project file that
 * exports it. Anything that cannot be resolved inside the scanned project —
 * a package, an unindexed file, a non-literal value — stays `null`
 * (unknown) rather than being reported as missing metadata.
 */
function resolveModuleMetadataObject(
  file: SourceFile,
  target: Required<BindingTarget>,
  exportName: MetadataExportName,
  context: MetadataResolutionContext,
  depth: number
): ObjectLiteralExpression | null {
  if (depth >= MAX_REEXPORT_DEPTH) {
    return null;
  }

  const resolvedPath = resolveProjectModulePath({
    containingFile: file.path,
    hasCandidate: (candidate) => context.filesByPath.has(candidate),
    moduleName: target.moduleName,
    project: context.project,
    resolver: context.resolver,
  });
  const targetFile = resolvedPath
    ? context.filesByPath.get(resolvedPath)
    : undefined;

  if (!targetFile) {
    return null;
  }

  for (const statement of context.getParsedFile(targetFile).statements) {
    if (hasExportModifier(statement)) {
      const object = getBindingMetadataObject(
        statement,
        target.localName,
        exportName
      );

      if (object !== undefined) {
        return object;
      }
    }

    const specifier = getExportSpecifierTarget(statement, target.localName);

    if (specifier) {
      return resolveBindingTarget(
        targetFile,
        specifier,
        exportName,
        context,
        depth + 1
      );
    }
  }

  return null;
}

/** Resolves a binding declared or imported at the top level of `file`. */
function resolveLocalMetadataObject(
  file: SourceFile,
  localName: string,
  exportName: MetadataExportName,
  context: MetadataResolutionContext,
  depth: number
): ObjectLiteralExpression | null {
  const { statements } = context.getParsedFile(file);

  for (const statement of statements) {
    const object = getBindingMetadataObject(statement, localName, exportName);

    if (object !== undefined) {
      return object;
    }
  }

  for (const statement of statements) {
    const importTarget = getNamedImportTarget(statement, localName);

    if (importTarget) {
      return resolveModuleMetadataObject(
        file,
        importTarget,
        exportName,
        context,
        depth + 1
      );
    }
  }

  return null;
}

function resolveBindingTarget(
  file: SourceFile,
  target: BindingTarget,
  exportName: MetadataExportName,
  context: MetadataResolutionContext,
  depth: number
): ObjectLiteralExpression | null {
  return target.moduleName === undefined
    ? resolveLocalMetadataObject(
        file,
        target.localName,
        exportName,
        context,
        depth
      )
    : resolveModuleMetadataObject(
        file,
        { localName: target.localName, moduleName: target.moduleName },
        exportName,
        context,
        depth
      );
}

/**
 * Handles `export { metadata }` and `export { metadata } from "…"`, neither
 * of which puts an `export` modifier on a declaration.
 */
const getExportDeclarationMetadataObject = (
  file: SourceFile,
  statement: Statement,
  context: MetadataResolutionContext
): ObjectLiteralExpression | null | undefined => {
  for (const exportName of METADATA_EXPORT_NAMES) {
    const target = getExportSpecifierTarget(statement, exportName);

    if (target) {
      return resolveBindingTarget(file, target, exportName, context, 0);
    }
  }
};

const findMetadataExport = (
  file: SourceFile,
  context: MetadataResolutionContext
): MetadataExport | null => {
  const sourceFile = context.getParsedFile(file);

  for (const statement of sourceFile.statements) {
    const directObject = getStatementMetadataObject(statement);
    const object =
      directObject === undefined
        ? getExportDeclarationMetadataObject(file, statement, context)
        : directObject;

    if (object !== undefined) {
      return createMetadataExport(file, sourceFile, statement, object);
    }
  }

  return null;
};

const createMetadataResolutionContext = async (
  project: ProjectDiscovery,
  filesystemRoot: string,
  sourceFiles: SourceFile[]
): Promise<MetadataResolutionContext> => {
  const parsedFiles = new Map<string, TypeScriptSourceFile>();

  return {
    filesByPath: new Map(
      sourceFiles
        .filter((file) => SCRIPT_FILE_PATTERN.test(file.path))
        .map((file) => [path.resolve(file.path), file])
    ),
    getParsedFile: (file) => {
      const key = path.resolve(file.path);
      const cached = parsedFiles.get(key);

      if (cached) {
        return cached;
      }

      const parsed = parseSourceFile(file);
      parsedFiles.set(key, parsed);
      return parsed;
    },
    project,
    resolver: await getProjectModuleResolver(project, filesystemRoot),
  };
};

const getMissingFields = (metadata: MetadataExport): string[] => {
  const missing: string[] = [];

  if (metadata.title === "invalid" || metadata.title === "missing") {
    missing.push("title");
  }

  if (
    metadata.description === "invalid" ||
    metadata.description === "missing"
  ) {
    missing.push("description");
  }

  return missing;
};

const getInvalidOverrides = (metadata: MetadataExport): string[] =>
  [
    metadata.title === "invalid" ? "title" : null,
    metadata.description === "invalid" ? "description" : null,
  ].filter((field): field is string => field !== null);

const evaluateRootMetadata = (
  rootMetadata: MetadataExport,
  metadataExports: MetadataExport[]
): AuditRuleResult => {
  const missingRootFields = getMissingFields(rootMetadata);

  if (missingRootFields.length > 0) {
    return fail(
      `Root Next metadata is missing a non-empty ${missingRootFields.join(
        " and "
      )}.`,
      "Add meaningful title and description values to the root metadata export.",
      {
        filePath: rootMetadata.file.path,
        line: rootMetadata.line,
      }
    );
  }

  for (const metadata of metadataExports) {
    if (metadata === rootMetadata) {
      continue;
    }

    const invalidOverrides = getInvalidOverrides(metadata);

    if (invalidOverrides.length > 0) {
      return fail(
        `Next metadata explicitly overrides ${invalidOverrides.join(
          " and "
        )} with an empty value.`,
        "Remove the empty override to inherit root metadata, or provide a meaningful value.",
        {
          filePath: metadata.file.path,
          line: metadata.line,
        }
      );
    }
  }

  return pass(
    "Next routes inherit or provide non-empty title and description metadata.",
    rootMetadata.file.path,
    rootMetadata.line
  );
};

const evaluateMetadataWithoutRoot = (
  metadataExports: MetadataExport[]
): AuditRuleResult => {
  const completeMetadata = metadataExports.find(
    (metadata) => getMissingFields(metadata).length === 0
  );

  if (completeMetadata) {
    return pass(
      "Next metadata includes a non-empty title and description.",
      completeMetadata.file.path,
      completeMetadata.line
    );
  }

  const incompleteMetadata = metadataExports[0];

  if (incompleteMetadata) {
    const missing = getMissingFields(incompleteMetadata);
    return fail(
      `Next metadata is missing a non-empty ${missing.join(" and ")}.`,
      "Add meaningful title and description values to metadata or generateMetadata.",
      {
        filePath: incompleteMetadata.file.path,
        line: incompleteMetadata.line,
      }
    );
  }

  return fail(
    "No complete Next metadata export was found.",
    "Export metadata or generateMetadata with meaningful title and description values."
  );
};

const evaluateNextMetadata = async (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<AuditRuleResult> => {
  const appDir = project.paths.appDir;

  if (!appDir) {
    return notApplicable("No Next App Router directory was found.");
  }

  const resolvedAppDir = path.resolve(appDir);
  const sourceFiles = await getProjectSourceFiles(project);
  const context = await createMetadataResolutionContext(
    project,
    filesystemRoot,
    sourceFiles
  );
  const files = sourceFiles
    .filter((file) => {
      const relativePath = path.relative(resolvedAppDir, file.path);
      return (
        relativePath !== ".." &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath) &&
        APP_METADATA_FILE_PATTERN.test(path.basename(file.path))
      );
    })
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const metadataExports = files
    .map((file) => findMetadataExport(file, context))
    .filter((metadata): metadata is MetadataExport => metadata !== null);
  const rootMetadata = metadataExports.find(
    (metadata) =>
      path.dirname(path.resolve(metadata.file.path)) === resolvedAppDir &&
      path.basename(metadata.file.path).startsWith("layout.")
  );

  return rootMetadata
    ? evaluateRootMetadata(rootMetadata, metadataExports)
    : evaluateMetadataWithoutRoot(metadataExports);
};

const evaluateTanstackStartMetadata = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  for (const file of await getTanstackMetaFiles(project)) {
    if (!file.hasHeadOption) {
      continue;
    }

    const titleEntry = file.entries.find((entry) =>
      hasPresentField(entry, "title")
    );
    const descriptionEntry = findContentEntry(
      file.entries,
      ["name"],
      ["description"]
    );

    if (titleEntry && descriptionEntry) {
      return pass(
        "TanStack Start head() metadata includes a non-empty title and description.",
        file.filePath,
        titleEntry.line
      );
    }
  }

  return fail(
    "No TanStack Start head() metadata with a non-empty title and description was found.",
    "Return `meta` entries with a title and a description from the root route's `head()` option."
  );
};

const evaluateAstroMetadata = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const astroFiles = await getAstroSourceFiles(project);
  let titleMatch: { file: SourceFile; line: number } | null = null;
  let hasDescription = false;

  for (const file of astroFiles) {
    if (!titleMatch) {
      const line = getTextLineNumber(file.content, HTML_TITLE_PATTERN);

      if (line !== undefined) {
        titleMatch = { file, line };
      }
    }

    if (!hasDescription && TEMPLATE_DESCRIPTION_PATTERN.test(file.content)) {
      hasDescription = true;
    }

    if (titleMatch && hasDescription) {
      return pass(
        "Astro document metadata includes a non-empty title and description.",
        titleMatch.file.path,
        titleMatch.line
      );
    }
  }

  const missing = [
    titleMatch ? null : "a title element",
    hasDescription ? null : "a description meta tag",
  ].filter((item): item is string => item !== null);

  return fail(
    `Astro document metadata is missing ${missing.join(" and ")}.`,
    "Add a meaningful title element and description meta tag to the layout's head."
  );
};

const evaluateInertiaMetadata = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const files = await getProjectSourceFiles(project);
  let titleMatch: { file: SourceFile; line: number } | null = null;
  let hasDescription = false;

  for (const file of files) {
    if (!titleMatch) {
      const line = getTextLineNumber(file.content, INERTIA_HEAD_TITLE_PATTERN);

      if (line !== undefined) {
        titleMatch = { file, line };
      }
    }

    if (!hasDescription && TEMPLATE_DESCRIPTION_PATTERN.test(file.content)) {
      hasDescription = true;
    }

    if (titleMatch && hasDescription) {
      return pass(
        "Inertia Head metadata includes a title and description.",
        titleMatch.file.path,
        titleMatch.line
      );
    }
  }

  const missing = [
    titleMatch ? null : "an Inertia `<Head>` title",
    hasDescription ? null : "a description meta tag",
  ].filter((item): item is string => item !== null);

  return fail(
    `Document metadata is missing ${missing.join(" and ")}.`,
    'Render Inertia\'s `<Head>` with a title and a `<meta name="description">` entry.'
  );
};

const evaluateHtmlMetadata = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const indexPath = path.join(project.rootDir, "index.html");
  const document = await readProjectSourceFile(project, indexPath);

  if (!document) {
    return notApplicable("No HTML document entry file was found.");
  }

  const hasTitle = HTML_TITLE_PATTERN.test(document.content);
  const hasDescription = HTML_DESCRIPTION_PATTERN.test(document.content);

  if (hasTitle && hasDescription) {
    return pass(
      "HTML metadata includes a non-empty title and description.",
      indexPath,
      getTextLineNumber(document.content, HTML_TITLE_PATTERN)
    );
  }

  return fail(
    "The HTML document is missing a non-empty title or description.",
    "Add a meaningful title element and description meta tag.",
    { filePath: indexPath }
  );
};

const evaluatePagesMetadata = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const pagesDir = project.paths.pagesDir;

  if (!pagesDir) {
    return notApplicable("No Next Pages Router directory was found.");
  }

  const resolvedPagesDir = path.resolve(pagesDir);
  const files = (await getProjectSourceFiles(project))
    .filter((file) => {
      const relativePath = path.relative(resolvedPagesDir, file.path);
      return (
        relativePath !== ".." &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath)
      );
    })
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const completeFile = files.find(
    (file) =>
      HTML_TITLE_PATTERN.test(file.content) &&
      TEMPLATE_DESCRIPTION_PATTERN.test(file.content)
  );

  if (completeFile) {
    return pass(
      "Pages Router head metadata includes a non-empty title and description.",
      completeFile.path,
      getTextLineNumber(completeFile.content, HTML_TITLE_PATTERN)
    );
  }

  if (files.length === 0) {
    return notApplicable("No Next Pages Router source file was found.");
  }

  return fail(
    "No Pages Router source provides both a non-empty title and description.",
    "Add meaningful title and description metadata through `next/head` in the Pages Router.",
    { filePath: files[0]?.path }
  );
};

const metadataTitleDescriptionCompleteRule: AuditRule = {
  adapters: ["core"],
  category: "production-polish",
  confidence: "high",
  description: "Checks for non-empty document title and description metadata.",
  id: "metadata-title-description-complete",
  maxScore: 3,
  run: async ({ filesystemRoot, project }) => {
    if (project.versions.next && project.paths.appDir) {
      const appResult = await evaluateNextMetadata(project, filesystemRoot);

      if (appResult.status !== "pass" || !project.paths.pagesDir) {
        return appResult;
      }

      const pagesResult = await evaluatePagesMetadata(project);

      if (pagesResult.status !== "pass") {
        return pagesResult;
      }

      const firstEvidence = appResult.evidence?.[0];
      return pass(
        "Both Next router trees provide non-empty title and description metadata.",
        firstEvidence?.filePath,
        firstEvidence?.line
      );
    }

    if (project.versions.next && project.paths.pagesDir) {
      return evaluatePagesMetadata(project);
    }

    if (project.versions.tanstackStart && project.paths.routesDir) {
      return evaluateTanstackStartMetadata(project);
    }

    if (project.versions.astro && project.paths.astroPagesDir) {
      return evaluateAstroMetadata(project);
    }

    if (project.versions.inertia && project.paths.inertiaPagesDir) {
      return evaluateInertiaMetadata(project);
    }

    return evaluateHtmlMetadata(project);
  },
  severity: "warning",
  title: "metadata title and description are complete",
};

export { metadataTitleDescriptionCompleteRule };
