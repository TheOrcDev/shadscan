import path from "node:path";
import {
  forEachChild,
  isIdentifier,
  isImportDeclaration,
  isJsxAttribute,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isJsxSpreadAttribute,
  isNamedImports,
  isNamespaceImport,
  isObjectLiteralExpression,
  isStringLiteral,
  type Node,
  type SourceFile as TypeScriptSourceFile,
} from "typescript";
import { getParsedSourceFile } from "../ast";
import type { ProjectDiscovery } from "../discovery";
import { getAstroMountedBindings } from "./astro-mounts";
import { getLocalReExports, getReachableExport } from "./local-re-exports";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";
import { findRootShells } from "./root-shells";
import {
  getProjectSourceFiles,
  getTextLineNumber,
  type SourceFile,
} from "./source-files";

interface ImportBinding {
  importedName: string;
  localName: string;
}

interface ImportReference {
  bindings: ImportBinding[];
  line: number;
  moduleName: string;
}

interface ToastEvidence {
  filePath: string;
  line: number;
}

interface ToastRuntimeEvidence extends ToastEvidence {
  moduleName: string;
}

interface ToastRuntimeAnalysis {
  hasDependency: boolean;
  mount: (ToastEvidence & { componentName: string }) | null;
  runtime: ToastRuntimeEvidence | null;
  shell: SourceFile | null;
}

interface ParsedProjectFile {
  file: SourceFile;
  sourceFile: TypeScriptSourceFile;
}

const MAX_LOCAL_IMPORT_DEPTH = 3;
const ALL_EXPORTED_NAMES = new Set(["*", "default"]);
const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const TOAST_NAME_PATTERN = /(?:sonner|toast)/i;
const TOAST_RUNTIMES = [
  {
    dependencyName: "@base-ui/react",
    moduleName: "@base-ui/react/toast",
  },
  {
    dependencyName: "@radix-ui/react-toast",
    moduleName: "@radix-ui/react-toast",
  },
  { dependencyName: "radix-ui", moduleName: "radix-ui" },
  { dependencyName: "react-hot-toast", moduleName: "react-hot-toast" },
  { dependencyName: "sonner", moduleName: "sonner" },
] as const;
const analysisCache = new WeakMap<
  ProjectDiscovery,
  Map<string, Promise<ToastRuntimeAnalysis>>
>();

const parseSourceFile = (file: SourceFile): ParsedProjectFile => ({
  file,
  sourceFile: getParsedSourceFile(file).sourceFile,
});

const getLineNumber = (sourceFile: TypeScriptSourceFile, node: Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const walkNodes = (node: Node, visitor: (node: Node) => unknown): void => {
  if (visitor(node) === false) {
    return;
  }

  forEachChild(node, (child) => {
    walkNodes(child, visitor);
  });
};

const getImportReferences = (
  sourceFile: TypeScriptSourceFile
): ImportReference[] => {
  const references: ImportReference[] = [];

  for (const statement of sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier)
      )
    ) {
      continue;
    }

    const bindings: ImportBinding[] = [];
    const importClause = statement.importClause;

    if (importClause?.name) {
      bindings.push({
        importedName: "default",
        localName: importClause.name.text,
      });
    }

    const namedBindings = importClause?.namedBindings;

    if (namedBindings && isNamespaceImport(namedBindings)) {
      bindings.push({ importedName: "*", localName: namedBindings.name.text });
    } else if (namedBindings && isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        bindings.push({
          importedName: element.propertyName?.text ?? element.name.text,
          localName: element.name.text,
        });
      }
    }

    references.push({
      bindings,
      line: getLineNumber(sourceFile, statement),
      moduleName: statement.moduleSpecifier.text,
    });
  }

  return references;
};

const getReferencedIdentifiers = (
  sourceFile: TypeScriptSourceFile
): Set<string> => {
  const identifiers = new Set<string>();

  walkNodes(sourceFile, (node) => {
    if (isImportDeclaration(node)) {
      return false;
    }

    if (isIdentifier(node)) {
      identifiers.add(node.text);
    }

    return true;
  });

  return identifiers;
};

const getRenderedBindings = (
  sourceFile: TypeScriptSourceFile
): Map<string, number> => {
  const renderedBindings = new Map<string, number>();

  walkNodes(sourceFile, (node) => {
    if (!(isJsxOpeningElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const rootName = node.tagName.getText(sourceFile).split(".")[0];

    if (rootName) {
      renderedBindings.set(rootName, getLineNumber(sourceFile, node));
    }
  });

  return renderedBindings;
};

const resolveLocalImport = (
  moduleName: string,
  containingFile: string,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  filesByPath: Map<string, ParsedProjectFile>
): ParsedProjectFile | null => {
  const resolvedPath = resolveProjectModulePath({
    containingFile,
    hasCandidate: (candidate) => filesByPath.has(candidate),
    moduleName,
    project,
    resolver,
  });

  return resolvedPath ? (filesByPath.get(resolvedPath) ?? null) : null;
};

const isRuntimeImport = (
  reference: ImportReference,
  referencedIdentifiers: ReadonlySet<string>,
  project: ProjectDiscovery
): boolean => {
  const runtime = TOAST_RUNTIMES.find(
    (candidate) => candidate.moduleName === reference.moduleName
  );

  if (!(runtime && project.dependencies[runtime.dependencyName])) {
    return false;
  }

  const usedBindings = reference.bindings.filter((binding) =>
    referencedIdentifiers.has(binding.localName)
  );

  if (reference.moduleName === "@base-ui/react/toast") {
    return usedBindings.some((binding) => binding.importedName === "Toast");
  }

  if (reference.moduleName === "radix-ui") {
    return usedBindings.some((binding) => binding.importedName === "Toast");
  }

  if (reference.moduleName === "@radix-ui/react-toast") {
    return usedBindings.some((binding) =>
      ["*", "Provider", "ToastProvider", "Viewport"].includes(
        binding.importedName
      )
    );
  }

  if (
    reference.moduleName === "sonner" ||
    reference.moduleName === "react-hot-toast"
  ) {
    return usedBindings.some((binding) => binding.importedName === "Toaster");
  }

  return false;
};

const REEXPORTED_RUNTIME_NAMES: Readonly<Record<string, readonly string[]>> = {
  "@base-ui/react/toast": ["Toast"],
  "@radix-ui/react-toast": ["Provider", "ToastProvider", "Viewport"],
  "radix-ui": ["Toast"],
  "react-hot-toast": ["Toaster"],
  sonner: ["Toaster"],
};

const runtimeFromReExport = (
  reexport: { line: number; moduleName: string; names: ReadonlySet<string> },
  project: ProjectDiscovery,
  filePath: string
): ToastRuntimeEvidence | null => {
  const runtime = TOAST_RUNTIMES.find(
    (candidate) => candidate.moduleName === reexport.moduleName
  );
  const accepted = REEXPORTED_RUNTIME_NAMES[reexport.moduleName];

  if (!(runtime && accepted && project.dependencies[runtime.dependencyName])) {
    return null;
  }

  const selected = reexport.names.has("*")
    ? true
    : accepted.some((name) => reexport.names.has(name));

  if (!selected) {
    return null;
  }

  return {
    filePath,
    line: reexport.line,
    moduleName: reexport.moduleName,
  };
};

const runtimeThroughReExports = (
  currentFile: ParsedProjectFile,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  filesByPath: Map<string, ParsedProjectFile>,
  visitedFiles: Map<string, number>,
  depth: number,
  wantedNames: ReadonlySet<string>,
  currentPath: string
): ToastRuntimeEvidence | null => {
  for (const reexport of getLocalReExports(
    currentFile.sourceFile,
    wantedNames
  )) {
    const localFile = resolveLocalImport(
      reexport.moduleName,
      currentPath,
      project,
      resolver,
      filesByPath
    );

    if (!localFile) {
      const runtime = runtimeFromReExport(
        reexport,
        project,
        currentFile.file.path
      );

      if (runtime) {
        return runtime;
      }

      continue;
    }

    const runtime = findRuntimeThroughLocalImports(
      localFile,
      project,
      resolver,
      filesByPath,
      visitedFiles,
      depth + 1,
      reexport.names
    );

    if (runtime) {
      return runtime;
    }
  }

  return null;
};

const runtimeThroughUsedImports = (
  currentFile: ParsedProjectFile,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  filesByPath: Map<string, ParsedProjectFile>,
  visitedFiles: Map<string, number>,
  depth: number,
  imports: ImportReference[],
  visibleNames: ReadonlySet<string>
): ToastRuntimeEvidence | null => {
  for (const reference of imports) {
    const names = new Set<string>();

    for (const binding of reference.bindings) {
      if (visibleNames.has(binding.localName)) {
        names.add(binding.importedName);
      }
    }

    if (names.size === 0) {
      continue;
    }

    const localFile = resolveLocalImport(
      reference.moduleName,
      currentFile.file.path,
      project,
      resolver,
      filesByPath
    );

    if (!localFile) {
      continue;
    }

    const runtime = findRuntimeThroughLocalImports(
      localFile,
      project,
      resolver,
      filesByPath,
      visitedFiles,
      depth + 1,
      names
    );

    if (runtime) {
      return runtime;
    }
  }

  return null;
};

const findRuntimeThroughLocalImports = (
  currentFile: ParsedProjectFile,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  filesByPath: Map<string, ParsedProjectFile>,
  visitedFiles: Map<string, number>,
  depth: number,
  wantedNames: ReadonlySet<string> = ALL_EXPORTED_NAMES
): ToastRuntimeEvidence | null => {
  const currentPath = path.resolve(currentFile.file.path);
  const visitKey = `${currentPath}:${[...wantedNames].sort().join(",")}`;
  const previousDepth = visitedFiles.get(visitKey);

  if (previousDepth !== undefined && previousDepth <= depth) {
    return null;
  }

  visitedFiles.set(visitKey, depth);
  const imports = getImportReferences(currentFile.sourceFile);
  const referencedIdentifiers = getReferencedIdentifiers(
    currentFile.sourceFile
  );
  const surface = getReachableExport(currentFile.sourceFile, wantedNames);
  const visibleNames = surface ? surface.names : referencedIdentifiers;

  for (const reference of imports) {
    if (isRuntimeImport(reference, visibleNames, project)) {
      return {
        filePath: currentFile.file.path,
        line: reference.line,
        moduleName: reference.moduleName,
      };
    }
  }

  if (depth >= MAX_LOCAL_IMPORT_DEPTH) {
    return null;
  }

  return (
    runtimeThroughReExports(
      currentFile,
      project,
      resolver,
      filesByPath,
      visitedFiles,
      depth,
      wantedNames,
      currentPath
    ) ??
    runtimeThroughUsedImports(
      currentFile,
      project,
      resolver,
      filesByPath,
      visitedFiles,
      depth,
      imports,
      visibleNames
    )
  );
};

interface LocalImportContext {
  filesByPath: Map<string, ParsedProjectFile>;
  project: ProjectDiscovery;
  resolver: ProjectModuleResolver;
}

/**
 * JSX passed as data rather than rendered in the component's own element
 * tree: attribute values such as `<Route element={<Settings />} />` and
 * object-literal properties such as `{ path: "/", element: <Home /> }` in a
 * route config. Route elements only render on their route, so they are not
 * part of the shell.
 */
const isDetachedJsxContainer = (node: Node): boolean =>
  isJsxAttribute(node) ||
  isJsxSpreadAttribute(node) ||
  isObjectLiteralExpression(node);

const getElementTreeBindings = (
  sourceFile: TypeScriptSourceFile
): Set<string> => {
  const bindings = new Set<string>();

  walkNodes(sourceFile, (node) => {
    if (isDetachedJsxContainer(node)) {
      return false;
    }

    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      const rootName = node.tagName.getText(sourceFile).split(".")[0];

      if (rootName) {
        bindings.add(rootName);
      }
    }

    return true;
  });

  return bindings;
};

const getRenderedLocalFiles = (
  currentFile: ParsedProjectFile,
  context: LocalImportContext
): ParsedProjectFile[] => {
  const renderedBindings = getElementTreeBindings(currentFile.sourceFile);
  const localFiles: ParsedProjectFile[] = [];

  for (const reference of getImportReferences(currentFile.sourceFile)) {
    if (
      !reference.bindings.some((binding) =>
        renderedBindings.has(binding.localName)
      )
    ) {
      continue;
    }

    const localFile = resolveLocalImport(
      reference.moduleName,
      currentFile.file.path,
      context.project,
      context.resolver,
      context.filesByPath
    );

    if (localFile) {
      localFiles.push(localFile);
    }
  }

  return localFiles;
};

/**
 * Visits `root`, then the local modules behind the components it renders,
 * breadth-first for up to MAX_LOCAL_IMPORT_DEPTH hops, so a shell that
 * mounts `<Providers>` is credited with what the wrapper renders. Returns the
 * first non-null visitor result; the shallowest match wins.
 */
const findThroughRenderedLocalComponents = <T>(
  root: ParsedProjectFile,
  context: LocalImportContext,
  visit: (file: ParsedProjectFile) => T | null
): T | null => {
  const visitedFiles = new Set<string>();
  let frontier = [root];
  let depth = 0;

  while (frontier.length > 0) {
    const nextFrontier: ParsedProjectFile[] = [];

    for (const currentFile of frontier) {
      const currentPath = path.resolve(currentFile.file.path);

      if (visitedFiles.has(currentPath)) {
        continue;
      }

      visitedFiles.add(currentPath);
      const result = visit(currentFile);

      if (result !== null) {
        return result;
      }

      if (depth < MAX_LOCAL_IMPORT_DEPTH) {
        nextFrontier.push(...getRenderedLocalFiles(currentFile, context));
      }
    }

    frontier = nextFrontier;
    depth += 1;
  }

  return null;
};

const readShells = async (project: ProjectDiscovery): Promise<SourceFile[]> =>
  (await findRootShells(project)).flatMap((shell) => shell.files);

interface ToastShellContext extends LocalImportContext {
  hasDependency: boolean;
}

const analyzeToastFile = (
  currentFile: ParsedProjectFile,
  shell: SourceFile,
  context: ToastShellContext
): ToastRuntimeAnalysis | null => {
  const { filesByPath, hasDependency, project, resolver } = context;
  const { sourceFile } = currentFile;
  const filePath = currentFile.file.path;
  const renderedBindings = getRenderedBindings(sourceFile);

  for (const reference of getImportReferences(sourceFile)) {
    for (const binding of reference.bindings) {
      const mountLine = renderedBindings.get(binding.localName);
      const isToastMount =
        TOAST_NAME_PATTERN.test(binding.localName) ||
        TOAST_NAME_PATTERN.test(binding.importedName);

      if (!(mountLine && isToastMount)) {
        continue;
      }

      const mount = {
        componentName: binding.localName,
        filePath,
        line: mountLine,
      };
      const fileIdentifiers = getReferencedIdentifiers(sourceFile);

      if (isRuntimeImport(reference, fileIdentifiers, project)) {
        return {
          hasDependency,
          mount,
          runtime: {
            filePath,
            line: reference.line,
            moduleName: reference.moduleName,
          },
          shell,
        };
      }

      const localFile = resolveLocalImport(
        reference.moduleName,
        filePath,
        project,
        resolver,
        filesByPath
      );

      if (!localFile) {
        continue;
      }

      const runtime = findRuntimeThroughLocalImports(
        localFile,
        project,
        resolver,
        filesByPath,
        new Map<string, number>(),
        1,
        new Set([binding.importedName])
      );

      if (runtime) {
        return { hasDependency, mount, runtime, shell };
      }
    }
  }

  return null;
};

/**
 * Finds a toast mount rendered by the shell itself or by a local wrapper it
 * mounts, such as a `<Providers>` component that renders `<Toaster />`.
 */
const analyzeToastShell = (
  shell: SourceFile,
  context: ToastShellContext
): ToastRuntimeAnalysis | null => {
  const parsedShell =
    context.filesByPath.get(path.resolve(shell.path)) ?? parseSourceFile(shell);

  return findThroughRenderedLocalComponents(parsedShell, context, (file) =>
    analyzeToastFile(file, shell, context)
  );
};

const analyzeAstroToastMount = async (
  project: ProjectDiscovery,
  context: {
    resolver: ProjectModuleResolver;
    filesByPath: Map<string, ParsedProjectFile>;
    hasDependency: boolean;
    project: ProjectDiscovery;
  },
  sourceFiles: SourceFile[]
): Promise<ToastRuntimeAnalysis | null> => {
  const mountedBindings = await getAstroMountedBindings(project);

  for (const binding of mountedBindings) {
    if (
      !(
        TOAST_NAME_PATTERN.test(binding.localName) ||
        TOAST_NAME_PATTERN.test(binding.moduleSpecifier)
      )
    ) {
      continue;
    }

    // An island imported straight from a toast package (`import { Toaster }
    // from "sonner"` in .astro frontmatter) is mount and runtime at once.
    if (project.dependencies[binding.moduleSpecifier]) {
      const astroSource =
        sourceFiles.find((file) => file.path === binding.astroFilePath) ?? null;
      const line = astroSource
        ? (getTextLineNumber(
            astroSource.content,
            new RegExp(`<${binding.localName}\\b`)
          ) ?? 1)
        : 1;

      return {
        hasDependency: context.hasDependency,
        mount: {
          componentName: binding.localName,
          filePath: binding.astroFilePath,
          line,
        },
        runtime: {
          filePath: binding.astroFilePath,
          line,
          moduleName: binding.moduleSpecifier,
        },
        shell: astroSource,
      };
    }

    const resolved = resolveLocalImport(
      binding.moduleSpecifier,
      binding.astroFilePath,
      project,
      context.resolver,
      context.filesByPath
    );

    if (!resolved) {
      continue;
    }

    const componentAnalysis = analyzeToastShell(resolved.file, context);

    if (!componentAnalysis?.runtime) {
      continue;
    }

    const astroSource =
      sourceFiles.find((file) => file.path === binding.astroFilePath) ?? null;
    const line = astroSource
      ? (getTextLineNumber(
          astroSource.content,
          new RegExp(`<${binding.localName}\\b`)
        ) ?? 1)
      : 1;

    return {
      hasDependency: context.hasDependency,
      mount: {
        componentName: binding.localName,
        filePath: binding.astroFilePath,
        line,
      },
      runtime: componentAnalysis.runtime,
      shell: astroSource,
    };
  }

  return null;
};

const runToastRuntimeAnalysis = async (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<ToastRuntimeAnalysis> => {
  const resolver = await getProjectModuleResolver(project, filesystemRoot);
  const hasDependency = TOAST_RUNTIMES.some(
    (runtime) => project.dependencies[runtime.dependencyName]
  );
  const shells = await readShells(project);
  const firstShell = shells[0] ?? null;
  const isAstro = Boolean(
    project.versions.astro && project.paths.astroPagesDir
  );

  if (!(hasDependency && (firstShell || isAstro))) {
    return { hasDependency, mount: null, runtime: null, shell: firstShell };
  }

  const sourceFiles = await getProjectSourceFiles(project);
  const parsedFiles = sourceFiles
    .filter((file) => SCRIPT_FILE_PATTERN.test(file.path))
    .map(parseSourceFile);
  const filesByPath = new Map(
    parsedFiles.map((file) => [path.resolve(file.file.path), file])
  );
  const context = {
    filesByPath,
    hasDependency,
    project,
    resolver,
  };

  if (isAstro) {
    const astroAnalysis = await analyzeAstroToastMount(
      project,
      context,
      sourceFiles
    );

    if (astroAnalysis) {
      return astroAnalysis;
    }
  }

  for (const shell of shells) {
    if (!SCRIPT_FILE_PATTERN.test(shell.path)) {
      continue;
    }

    const analysis = analyzeToastShell(shell, context);

    if (analysis) {
      return analysis;
    }
  }

  return { hasDependency, mount: null, runtime: null, shell: firstShell };
};

const analyzeToastRuntime = (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<ToastRuntimeAnalysis> => {
  const cacheKey = path.resolve(filesystemRoot);
  const projectCache = analysisCache.get(project) ?? new Map();
  const cachedAnalysis = projectCache.get(cacheKey);

  if (cachedAnalysis) {
    return cachedAnalysis;
  }

  const analysis = runToastRuntimeAnalysis(project, filesystemRoot);
  projectCache.set(cacheKey, analysis);
  analysisCache.set(project, projectCache);
  return analysis;
};

export type { LocalImportContext, ParsedProjectFile, ToastRuntimeAnalysis };
export {
  analyzeToastRuntime,
  findThroughRenderedLocalComponents,
  parseSourceFile,
};
