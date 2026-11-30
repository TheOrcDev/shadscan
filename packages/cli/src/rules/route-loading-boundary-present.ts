import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  type ArrowFunction,
  canHaveModifiers,
  type FunctionDeclaration,
  type FunctionExpression,
  forEachChild,
  getModifiers,
  isArrowFunction,
  isAwaitExpression,
  isBlock,
  isCallExpression,
  isExportAssignment,
  isExpressionStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isImportDeclaration,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isNamedImports,
  isNamespaceImport,
  isNumericLiteral,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableStatement,
  type Node,
  SyntaxKind,
  type SourceFile as TypeScriptSourceFile,
} from "typescript";
import { getParsedSourceFile, parseProjectSourceFiles } from "../ast";
import type { AuditRule } from "../audit";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";
import {
  getReactRouterAppFiles,
  getReactRouterRouteModules,
  HYDRATE_FALLBACK_EXPORT_PATTERN,
  LOADER_EXPORT_PATTERN,
  USE_NAVIGATION_PATTERN,
} from "./react-router-modules";
import { fail, notApplicable, pass } from "./rule-result";
import {
  fileExists,
  findFiles,
  findSourceMatch,
  getProjectSourceFiles,
  getTextLineNumber,
  readProjectSourceFile,
  type SourceFile,
} from "./source-files";

interface DynamicRouteEvidence {
  line: number;
  signal: string;
}

type PageFunction = ArrowFunction | FunctionDeclaration | FunctionExpression;

interface RequestApiBindings {
  /** Local names of directly imported request APIs, e.g. `cookies`. */
  named: Set<string>;
  /** Namespace imports of a request-API module, e.g. `h` in `import * as h`. */
  namespaces: Set<string>;
}

interface ChildModuleContext {
  filesByPath: Map<string, SourceFile>;
  parsedFiles: Map<string, TypeScriptSourceFile>;
  project: ProjectDiscovery;
  resolver: ProjectModuleResolver;
}

/** Upper bound on imported component modules followed from one page. */
const MAX_CHILD_COMPONENT_FILES = 32;
const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const DEFAULT_EXPORT_PATTERN =
  /\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b/;

const SUSPENSE_FALLBACK_PATTERN = /<Suspense\b[^>]*\bfallback=/;
const REQUEST_API_IMPORTS = new Set([
  "connection",
  "cookies",
  "draftMode",
  "headers",
]);

const getLineNumber = (sourceFile: TypeScriptSourceFile, node: Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const hasModifier = (node: Node, kind: SyntaxKind): boolean =>
  canHaveModifiers(node) &&
  Boolean(getModifiers(node)?.some((modifier) => modifier.kind === kind));

const getExplicitDynamicEvidence = (
  sourceFile: TypeScriptSourceFile
): DynamicRouteEvidence | null => {
  for (const statement of sourceFile.statements) {
    if (
      !(
        isVariableStatement(statement) &&
        hasModifier(statement, SyntaxKind.ExportKeyword)
      )
    ) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (!(isIdentifier(declaration.name) && declaration.initializer)) {
        continue;
      }

      if (
        declaration.name.text === "dynamic" &&
        isStringLiteral(declaration.initializer) &&
        declaration.initializer.text === "force-dynamic"
      ) {
        return {
          line: getLineNumber(sourceFile, declaration),
          signal: 'dynamic = "force-dynamic"',
        };
      }

      if (
        declaration.name.text === "revalidate" &&
        isNumericLiteral(declaration.initializer) &&
        Number(declaration.initializer.text) === 0
      ) {
        return {
          line: getLineNumber(sourceFile, declaration),
          signal: "revalidate = 0",
        };
      }
    }
  }

  return null;
};

const getRequestApiBindings = (
  sourceFile: TypeScriptSourceFile
): RequestApiBindings => {
  const bindings: RequestApiBindings = {
    named: new Set<string>(),
    namespaces: new Set<string>(),
  };

  for (const statement of sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier) &&
        ["next/headers", "next/server"].includes(statement.moduleSpecifier.text)
      )
    ) {
      continue;
    }

    const namedBindings = statement.importClause?.namedBindings;

    if (namedBindings && isNamespaceImport(namedBindings)) {
      bindings.namespaces.add(namedBindings.name.text);
      continue;
    }

    if (!(namedBindings && isNamedImports(namedBindings))) {
      continue;
    }

    for (const element of namedBindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text;

      if (REQUEST_API_IMPORTS.has(importedName)) {
        bindings.named.add(element.name.text);
      }
    }
  }

  return bindings;
};

const getRequestApiCallSignal = (
  node: Node,
  bindings: RequestApiBindings
): string | null => {
  if (!isCallExpression(node)) {
    return null;
  }

  const callee = node.expression;

  if (isIdentifier(callee)) {
    return bindings.named.has(callee.text) ? `${callee.text}()` : null;
  }

  return isPropertyAccessExpression(callee) &&
    isIdentifier(callee.expression) &&
    bindings.namespaces.has(callee.expression.text) &&
    REQUEST_API_IMPORTS.has(callee.name.text)
    ? `${callee.expression.text}.${callee.name.text}()`
    : null;
};

const getLocalFunction = (
  sourceFile: TypeScriptSourceFile,
  name: string
): PageFunction | null => {
  for (const statement of sourceFile.statements) {
    if (isFunctionDeclaration(statement) && statement.name?.text === name) {
      return statement;
    }

    if (!isVariableStatement(statement)) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      const initializer = declaration.initializer;

      if (
        isIdentifier(declaration.name) &&
        declaration.name.text === name &&
        initializer &&
        (isArrowFunction(initializer) || isFunctionExpression(initializer))
      ) {
        return initializer;
      }
    }
  }

  return null;
};

const getDefaultPageFunction = (
  sourceFile: TypeScriptSourceFile
): PageFunction | null => {
  for (const statement of sourceFile.statements) {
    if (
      isFunctionDeclaration(statement) &&
      hasModifier(statement, SyntaxKind.ExportKeyword) &&
      hasModifier(statement, SyntaxKind.DefaultKeyword)
    ) {
      return statement;
    }
  }

  const defaultExport = sourceFile.statements.find(isExportAssignment);
  const expression = defaultExport?.expression;

  if (
    expression &&
    (isArrowFunction(expression) || isFunctionExpression(expression))
  ) {
    return expression;
  }

  // `export default Page` naming a function declaration or a
  // `const Page = async () => ...` component.
  return expression && isIdentifier(expression)
    ? getLocalFunction(sourceFile, expression.text)
    : null;
};

const getSearchParamsBindings = (
  pageFunction: PageFunction
): { direct: Set<string>; props: Set<string> } => {
  const direct = new Set<string>();
  const props = new Set<string>();
  const firstParameter = pageFunction.parameters[0];

  if (!firstParameter) {
    return { direct, props };
  }

  if (isIdentifier(firstParameter.name)) {
    props.add(firstParameter.name.text);
    return { direct, props };
  }

  if (!isObjectBindingPattern(firstParameter.name)) {
    return { direct, props };
  }

  for (const element of firstParameter.name.elements) {
    const propertyName = element.propertyName;
    let sourceName: string | null = null;

    if (
      propertyName &&
      (isIdentifier(propertyName) || isStringLiteral(propertyName))
    ) {
      sourceName = propertyName.text;
    } else if (isIdentifier(element.name)) {
      sourceName = element.name.text;
    }

    if (sourceName === "searchParams" && isIdentifier(element.name)) {
      direct.add(element.name.text);
    }
  }

  return { direct, props };
};

const getCallDynamicEvidence = (
  node: Node,
  sourceFile: TypeScriptSourceFile,
  requestApiBindings: RequestApiBindings,
  searchParamsBindings: Set<string>
): DynamicRouteEvidence | null => {
  if (!isCallExpression(node)) {
    return null;
  }

  const requestApiSignal = getRequestApiCallSignal(node, requestApiBindings);

  if (requestApiSignal) {
    return {
      line: getLineNumber(sourceFile, node),
      signal: requestApiSignal,
    };
  }

  const consumesSearchParams =
    isIdentifier(node.expression) &&
    node.expression.text === "use" &&
    node.arguments.some(
      (argument) =>
        isIdentifier(argument) && searchParamsBindings.has(argument.text)
    );

  return consumesSearchParams
    ? {
        line: getLineNumber(sourceFile, node),
        signal: "searchParams consumption",
      }
    : null;
};

const getAwaitDynamicEvidence = (
  node: Node,
  sourceFile: TypeScriptSourceFile,
  searchParamsBindings: { direct: Set<string>; props: Set<string> }
): DynamicRouteEvidence | null => {
  if (!isAwaitExpression(node)) {
    return null;
  }

  const awaitsDirectBinding =
    isIdentifier(node.expression) &&
    searchParamsBindings.direct.has(node.expression.text);
  const awaitsPropsBinding =
    isPropertyAccessExpression(node.expression) &&
    isIdentifier(node.expression.expression) &&
    searchParamsBindings.props.has(node.expression.expression.text) &&
    node.expression.name.text === "searchParams";

  return awaitsDirectBinding || awaitsPropsBinding
    ? {
        line: getLineNumber(sourceFile, node),
        signal: "searchParams consumption",
      }
    : null;
};

/** First JSX element per rendered root binding (`<UI.Card>` -> `UI`). */
const getRenderedTagRoots = (
  root: Node,
  sourceFile: TypeScriptSourceFile
): Map<string, Node> => {
  const renderedRoots = new Map<string, Node>();
  const visit = (node: Node): void => {
    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      const rootName = node.tagName.getText(sourceFile).split(".")[0];

      if (rootName && !renderedRoots.has(rootName)) {
        renderedRoots.set(rootName, node);
      }
    }

    forEachChild(node, visit);
  };

  visit(root);
  return renderedRoots;
};

/** Inline `"use server"` actions run on submit, not while rendering. */
const isServerActionFunction = (node: Node): boolean => {
  if (
    !(
      (isArrowFunction(node) ||
        isFunctionDeclaration(node) ||
        isFunctionExpression(node)) &&
      node.body &&
      isBlock(node.body)
    )
  ) {
    return false;
  }

  const firstStatement = node.body.statements[0];

  return Boolean(
    firstStatement &&
      isExpressionStatement(firstStatement) &&
      isStringLiteral(firstStatement.expression) &&
      firstStatement.expression.text === "use server"
  );
};

const findRequestApiCall = (
  root: Node,
  sourceFile: TypeScriptSourceFile,
  bindings: RequestApiBindings
): DynamicRouteEvidence | null => {
  if (bindings.named.size === 0 && bindings.namespaces.size === 0) {
    return null;
  }

  let evidence: DynamicRouteEvidence | null = null;
  const visit = (node: Node): void => {
    if (evidence || isServerActionFunction(node)) {
      return;
    }

    const signal = getRequestApiCallSignal(node, bindings);

    if (signal) {
      evidence = { line: getLineNumber(sourceFile, node), signal };
      return;
    }

    forEachChild(node, visit);
  };

  visit(root);
  return evidence;
};

/**
 * Walks the page and the same-file components it renders, collecting those
 * components and every rendered root binding along the way.
 */
const collectPageRenderTree = (
  sourceFile: TypeScriptSourceFile,
  pageFunction: PageFunction
): { localComponents: PageFunction[]; renderedRoots: Map<string, Node> } => {
  const localComponents: PageFunction[] = [];
  const renderedRoots = new Map<string, Node>();
  const seenFunctions = new Set<PageFunction>([pageFunction]);
  const pending: PageFunction[] = [pageFunction];

  while (pending.length > 0) {
    const current = pending.shift();

    if (!current?.body) {
      continue;
    }

    for (const [renderedName, jsxNode] of getRenderedTagRoots(
      current.body,
      sourceFile
    )) {
      if (!renderedRoots.has(renderedName)) {
        renderedRoots.set(renderedName, jsxNode);
      }

      const localComponent = getLocalFunction(sourceFile, renderedName);

      if (localComponent && !seenFunctions.has(localComponent)) {
        seenFunctions.add(localComponent);
        localComponents.push(localComponent);
        pending.push(localComponent);
      }
    }
  }

  return { localComponents, renderedRoots };
};

const getLocalChildEvidence = (
  sourceFile: TypeScriptSourceFile,
  pageFunction: PageFunction,
  requestApiBindings: RequestApiBindings
): DynamicRouteEvidence | null => {
  const { localComponents } = collectPageRenderTree(sourceFile, pageFunction);

  for (const component of localComponents) {
    const evidence = component.body
      ? findRequestApiCall(component.body, sourceFile, requestApiBindings)
      : null;

    if (evidence) {
      return evidence;
    }
  }

  return null;
};

const getPageDynamicEvidence = (
  sourceFile: TypeScriptSourceFile
): DynamicRouteEvidence | null => {
  const explicitEvidence = getExplicitDynamicEvidence(sourceFile);

  if (explicitEvidence) {
    return explicitEvidence;
  }

  const pageFunction = getDefaultPageFunction(sourceFile);

  if (!pageFunction?.body) {
    return null;
  }

  const requestApiBindings = getRequestApiBindings(sourceFile);
  const searchParamsBindings = getSearchParamsBindings(pageFunction);
  let evidence: DynamicRouteEvidence | null = null;

  const visit = (node: Node): void => {
    if (evidence) {
      return;
    }

    evidence =
      getCallDynamicEvidence(
        node,
        sourceFile,
        requestApiBindings,
        searchParamsBindings.direct
      ) ?? getAwaitDynamicEvidence(node, sourceFile, searchParamsBindings);

    if (!evidence) {
      forEachChild(node, visit);
    }
  };

  visit(pageFunction.body);
  return (
    evidence ??
    getLocalChildEvidence(sourceFile, pageFunction, requestApiBindings)
  );
};

const getImportBindings = (
  sourceFile: TypeScriptSourceFile
): Map<string, string> => {
  const bindings = new Map<string, string>();

  for (const statement of sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier) &&
        statement.importClause
      ) ||
      statement.importClause.isTypeOnly
    ) {
      continue;
    }

    const moduleName = statement.moduleSpecifier.text;
    const { name, namedBindings } = statement.importClause;
    const localNames: string[] = name ? [name.text] : [];

    if (namedBindings && isNamespaceImport(namedBindings)) {
      localNames.push(namedBindings.name.text);
    } else if (namedBindings) {
      localNames.push(
        ...namedBindings.elements
          .filter((element) => !element.isTypeOnly)
          .map((element) => element.name.text)
      );
    }

    for (const localName of localNames) {
      bindings.set(localName, moduleName);
    }
  }

  return bindings;
};

const resolveChildModule = (
  moduleName: string,
  containingFile: string,
  context: ChildModuleContext
): string | null =>
  resolveProjectModulePath({
    containingFile,
    hasCandidate: (candidate) => context.filesByPath.has(candidate),
    moduleName,
    project: context.project,
    resolver: context.resolver,
  });

const parseChildModule = (
  modulePath: string,
  context: ChildModuleContext
): TypeScriptSourceFile | null => {
  const cached = context.parsedFiles.get(modulePath);

  if (cached) {
    return cached;
  }

  const file = context.filesByPath.get(modulePath);

  if (!file) {
    return null;
  }

  const { sourceFile } = getParsedSourceFile(file);
  context.parsedFiles.set(modulePath, sourceFile);
  return sourceFile;
};

const findRequestApiInModuleTree = (
  modulePath: string,
  context: ChildModuleContext,
  visited: Set<string>
): string | null => {
  const pending = [modulePath];

  while (pending.length > 0 && visited.size < MAX_CHILD_COMPONENT_FILES) {
    const currentPath = pending.shift();

    if (!currentPath || visited.has(currentPath)) {
      continue;
    }

    visited.add(currentPath);
    const file = context.filesByPath.get(currentPath);
    const sourceFile = parseChildModule(currentPath, context);

    // A child that wraps its own content in Suspense supplies its own
    // loading UI, so neither it nor its descendants need route coverage.
    if (!(file && sourceFile) || SUSPENSE_FALLBACK_PATTERN.test(file.content)) {
      continue;
    }

    const requestApiCall = findRequestApiCall(
      sourceFile,
      sourceFile,
      getRequestApiBindings(sourceFile)
    );

    if (requestApiCall) {
      const relativePath = path
        .relative(context.project.rootDir, currentPath)
        .split(path.sep)
        .join("/");
      return `${requestApiCall.signal} in ${relativePath}`;
    }

    const imports = getImportBindings(sourceFile);

    for (const renderedName of getRenderedTagRoots(
      sourceFile,
      sourceFile
    ).keys()) {
      const moduleName = imports.get(renderedName);
      const resolvedPath = moduleName
        ? resolveChildModule(moduleName, currentPath, context)
        : null;

      if (resolvedPath && !visited.has(resolvedPath)) {
        pending.push(resolvedPath);
      }
    }
  }

  return null;
};

/**
 * Follows components the page renders from other project modules and
 * reports the first request-API call found in that rendered tree.
 */
const getChildComponentDynamicEvidence = (
  sourceFile: TypeScriptSourceFile,
  pagePath: string,
  context: ChildModuleContext
): DynamicRouteEvidence | null => {
  const pageFunction = getDefaultPageFunction(sourceFile);

  if (!pageFunction?.body) {
    return null;
  }

  const { renderedRoots } = collectPageRenderTree(sourceFile, pageFunction);
  const imports = getImportBindings(sourceFile);
  const visited = new Set<string>([path.resolve(pagePath)]);

  for (const [renderedName, jsxNode] of renderedRoots) {
    const moduleName = imports.get(renderedName);
    const resolvedPath = moduleName
      ? resolveChildModule(moduleName, pagePath, context)
      : null;
    const signal = resolvedPath
      ? findRequestApiInModuleTree(resolvedPath, context, visited)
      : null;

    if (signal) {
      return { line: getLineNumber(sourceFile, jsxNode), signal };
    }
  }

  return null;
};

const hasNearestLoadingFile = async (
  pagePath: string,
  appDir: string
): Promise<boolean> => {
  let currentDir = path.dirname(pagePath);
  const resolvedAppDir = path.resolve(appDir);

  while (currentDir.startsWith(resolvedAppDir)) {
    for (const extension of ["tsx", "jsx", "ts", "js"]) {
      if (await fileExists(path.join(currentDir, `loading.${extension}`))) {
        return true;
      }
    }

    if (currentDir === resolvedAppDir) {
      break;
    }

    currentDir = path.dirname(currentDir);
  }

  return false;
};

const TANSTACK_LOADER_PATTERN = /\bloader\s*:/;
const TANSTACK_PENDING_PATTERN =
  /\b(?:defaultPendingComponent|pendingComponent)\s*:/;
// Only the router's `defaultPendingComponent` covers every route; a
// route-level `pendingComponent` covers that route alone.
const TANSTACK_CREATE_ROUTER_PATTERN = /\bcreateRouter\b/;
const TANSTACK_DEFAULT_PENDING_PATTERN = /\bdefaultPendingComponent\s*[:,}]/;
const SUSPENSE_MARKUP_PATTERN = /<Suspense\b/;

const runTanstackStartCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  const routesDir = project.paths.routesDir;

  if (!routesDir) {
    return notApplicable("No TanStack Start routes directory was found.");
  }

  const relativeRoutesDir = path.relative(project.rootDir, routesDir);
  const routePaths = (
    await findFiles(project.rootDir, [
      path.join(relativeRoutesDir, "**/*.{js,jsx,ts,tsx}"),
      path.join(relativeRoutesDir, "*.{js,jsx,ts,tsx}"),
    ])
  ).sort(compareCodeUnits);
  let loaderRouteCount = 0;
  let firstUncoveredRoute: { line: number | undefined; path: string } | null =
    null;
  let hasDefaultPending = false;

  const sourceFiles = await getProjectSourceFiles(project);
  for (const file of sourceFiles) {
    if (
      TANSTACK_CREATE_ROUTER_PATTERN.test(file.content) &&
      TANSTACK_DEFAULT_PENDING_PATTERN.test(file.content)
    ) {
      hasDefaultPending = true;
      break;
    }
  }

  for (const routePath of routePaths) {
    const content = await readFile(routePath, "utf8");

    if (!TANSTACK_LOADER_PATTERN.test(content)) {
      continue;
    }

    loaderRouteCount += 1;

    if (
      TANSTACK_PENDING_PATTERN.test(content) ||
      SUSPENSE_MARKUP_PATTERN.test(content) ||
      hasDefaultPending
    ) {
      continue;
    }

    firstUncoveredRoute ??= {
      line: getTextLineNumber(content, TANSTACK_LOADER_PATTERN),
      path: routePath,
    };
  }

  if (firstUncoveredRoute) {
    return fail(
      "Route declares a loader but has no pending coverage.",
      "Add `pendingComponent` to the route, `defaultPendingComponent` to `createRouter`, or wrap async content in Suspense with a useful fallback.",
      {
        filePath: firstUncoveredRoute.path,
        line: firstUncoveredRoute.line,
        roast: "A blank screen is not suspense. It is a hostage situation.",
      }
    );
  }

  if (loaderRouteCount === 0) {
    return notApplicable(
      "No TanStack Start routes declare loaders that would need pending coverage."
    );
  }

  return pass(
    `All ${loaderRouteCount} loader-backed routes have pending coverage.`
  );
};

const INERTIA_PROGRESS_DISABLED_PATTERN = /\bprogress\s*:\s*false\b/;
const INERTIA_ROUTER_START_PATTERN = /router\.on\(\s*["']start["']/;
const INERTIA_APP_ENTRY_CANDIDATES = [
  "resources/js/app.tsx",
  "resources/js/app.jsx",
  "resources/js/app.ts",
  "resources/js/app.js",
];

const runInertiaCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  let appEntry: Awaited<ReturnType<typeof readProjectSourceFile>> = null;

  for (const candidate of INERTIA_APP_ENTRY_CANDIDATES) {
    appEntry = await readProjectSourceFile(
      project,
      path.join(project.rootDir, candidate)
    );

    if (appEntry) {
      break;
    }
  }

  if (!appEntry) {
    return notApplicable(
      "No Inertia app entry (resources/js/app.tsx) was found."
    );
  }

  if (!INERTIA_PROGRESS_DISABLED_PATTERN.test(appEntry.content)) {
    return pass(
      "Inertia's navigation progress indicator is active.",
      appEntry.path
    );
  }

  const startHandler = await findSourceMatch(
    project,
    INERTIA_ROUTER_START_PATTERN
  );

  if (startHandler) {
    return pass(
      "Inertia progress is disabled but a custom router start handler provides loading feedback.",
      startHandler.file.path,
      startHandler.line
    );
  }

  return fail(
    "Inertia progress is disabled and no custom loading indicator was found.",
    'Re-enable the `progress` option in `createInertiaApp` or show loading feedback from a `router.on("start")` handler.',
    {
      filePath: appEntry.path,
      line: getTextLineNumber(
        appEntry.content,
        INERTIA_PROGRESS_DISABLED_PATTERN
      ),
      roast: "A blank screen is not suspense. It is a hostage situation.",
    }
  );
};

const runReactRouterCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  const modules = await getReactRouterRouteModules(project);
  // Resource routes (a loader without a default UI export) render nothing,
  // so they never need pending UI.
  const loaderModules = modules.filter(
    (file) =>
      LOADER_EXPORT_PATTERN.test(file.content) &&
      DEFAULT_EXPORT_PATTERN.test(file.content)
  );

  if (loaderModules.length === 0) {
    return notApplicable(
      "No React Router route modules export loaders that would need pending coverage."
    );
  }

  // Pending UI can live anywhere in the app: a HydrateFallback export, a
  // useNavigation() consumer, or a Suspense fallback around async content.
  const appFiles = await getReactRouterAppFiles(project);
  const coverage = appFiles.find(
    (file) =>
      HYDRATE_FALLBACK_EXPORT_PATTERN.test(file.content) ||
      USE_NAVIGATION_PATTERN.test(file.content) ||
      SUSPENSE_FALLBACK_PATTERN.test(file.content)
  );

  if (coverage) {
    return pass(
      `All ${loaderModules.length} loader-backed route modules have pending coverage.`,
      coverage.path
    );
  }

  const firstLoader = loaderModules[0];
  return fail(
    "Route modules declare loaders but the app has no pending coverage.",
    "Export `HydrateFallback` from a route module, or render pending UI from `useNavigation()` state.",
    {
      filePath: firstLoader?.path,
      line: firstLoader
        ? getTextLineNumber(firstLoader.content, LOADER_EXPORT_PATTERN)
        : undefined,
      roast: "A blank screen is not suspense. It is a hostage situation.",
    }
  );
};

const routeLoadingBoundaryPresentRule: AuditRule = {
  adapters: [
    "laravel-inertia-react",
    "next-app-router",
    "next-hybrid-router",
    "react-router-framework",
    "tanstack-start",
  ],
  category: "states",
  confidence: "medium",
  description:
    "Checks runtime-dynamic Next pages, loader-backed TanStack Start routes, and Inertia navigation for loading coverage.",
  id: "route-loading-boundary-present",
  maxScore: 4,
  run: async ({ filesystemRoot, project }) => {
    if (project.framework.adapter === "react-router-framework") {
      return runReactRouterCheck(project);
    }

    if (project.framework.adapter === "laravel-inertia-react") {
      return runInertiaCheck(project);
    }

    if (project.framework.adapter === "tanstack-start") {
      return runTanstackStartCheck(project);
    }

    const appDir = project.paths.appDir;

    if (!appDir) {
      return notApplicable("No Next App Router directory was found.");
    }

    const relativeAppDir = path.relative(project.rootDir, appDir);
    const pagePaths = (
      await findFiles(project.rootDir, [
        path.join(relativeAppDir, "**/page.{js,jsx,ts,tsx}"),
        path.join(relativeAppDir, "page.{js,jsx,ts,tsx}"),
      ])
    ).sort(compareCodeUnits);
    let dynamicRouteCount = 0;
    const parsedFilesByPath = new Map(
      (await parseProjectSourceFiles(project)).map((file) => [
        path.resolve(file.filePath),
        file,
      ])
    );
    const childModuleContext: ChildModuleContext = {
      filesByPath: new Map(
        (await getProjectSourceFiles(project))
          .filter((file) => SCRIPT_FILE_PATTERN.test(file.path))
          .map((file) => [path.resolve(file.path), file])
      ),
      parsedFiles: new Map(),
      project,
      resolver: await getProjectModuleResolver(project, filesystemRoot),
    };

    for (const pagePath of pagePaths) {
      // Reuse the indexed AST; pages outside the source index are read here.
      const { content, sourceFile } =
        parsedFilesByPath.get(path.resolve(pagePath)) ??
        getParsedSourceFile({
          content: await readFile(pagePath, "utf8"),
          path: pagePath,
        });
      const dynamicEvidence =
        getPageDynamicEvidence(sourceFile) ??
        getChildComponentDynamicEvidence(
          sourceFile,
          pagePath,
          childModuleContext
        );

      if (!dynamicEvidence) {
        continue;
      }

      dynamicRouteCount += 1;

      if (
        SUSPENSE_FALLBACK_PATTERN.test(content) ||
        (await hasNearestLoadingFile(pagePath, appDir))
      ) {
        continue;
      }

      return fail(
        `Runtime-dynamic route has no loading coverage (${dynamicEvidence.signal}).`,
        "Add a loading.tsx boundary in the route segment or wrap dynamic content in Suspense with a useful fallback.",
        {
          filePath: pagePath,
          line: dynamicEvidence.line,
          roast: "A blank screen is not suspense. It is a hostage situation.",
        }
      );
    }

    if (dynamicRouteCount === 0) {
      return notApplicable(
        "No statically identifiable runtime-dynamic Next pages were found."
      );
    }

    return pass(
      `All ${dynamicRouteCount} runtime-dynamic routes have loading coverage.`
    );
  },
  severity: "warning",
  title: "runtime-dynamic routes have loading boundaries",
};

export { routeLoadingBoundaryPresentRule };
