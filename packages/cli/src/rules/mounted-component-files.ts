import path from "node:path";
import {
  isImportDeclaration,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isNamedImports,
  isNamespaceImport,
  isStringLiteral,
  type Node,
  type SourceFile as TypeScriptSourceFile,
} from "typescript";
import { getParsedSourceFile, walkNodes } from "../ast";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import { getLocalReExports, getReachableExport } from "./local-re-exports";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";
import { getProjectSourceFiles, type SourceFile } from "./source-files";

interface ImportReference {
  importedNames: Map<string, string>;
  localNames: string[];
  moduleName: string;
}

interface PendingMount {
  file: ParsedProjectFile;
  names: ReadonlySet<string>;
}

interface ParsedProjectFile {
  file: SourceFile;
  sourceFile: TypeScriptSourceFile;
}

const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const LAYOUT_FILE_PATTERN = /(?:^|[/\\])layout\.[jt]sx?$/;
const ALL_EXPORTS = new Set(["*", "default"]);
const NEXT_LAYOUT_EXPORTS = new Set(["default"]);
const mountedFilesCache = new WeakMap<
  ProjectDiscovery,
  Map<string, Promise<Set<string>>>
>();

const parseSourceFile = (file: SourceFile): ParsedProjectFile => ({
  file,
  sourceFile: getParsedSourceFile(file).sourceFile,
});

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

    const localNames: string[] = [];
    const importedNames = new Map<string, string>();
    const importClause = statement.importClause;

    if (importClause?.name) {
      localNames.push(importClause.name.text);
      importedNames.set(importClause.name.text, "default");
    }

    const namedBindings = importClause?.namedBindings;

    if (namedBindings && isNamespaceImport(namedBindings)) {
      localNames.push(namedBindings.name.text);
      importedNames.set(namedBindings.name.text, "*");
    } else if (namedBindings && isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        if (element.isTypeOnly) {
          continue;
        }

        localNames.push(element.name.text);
        importedNames.set(
          element.name.text,
          (element.propertyName ?? element.name).text
        );
      }
    }

    references.push({
      importedNames,
      localNames,
      moduleName: statement.moduleSpecifier.text,
    });
  }

  return references;
};

const collectRenderedBindings = (
  sourceFile: TypeScriptSourceFile,
  root: Node,
  renderedBindings: Set<string>
): void => {
  walkNodes(root, (node) => {
    if (!(isJsxOpeningElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const rootName = node.tagName.getText(sourceFile).split(".")[0];

    if (rootName) {
      renderedBindings.add(rootName);
    }
  });
};

const getRenderedBindings = (
  sourceFile: TypeScriptSourceFile,
  wantedNames: ReadonlySet<string>
): Set<string> => {
  const renderedBindings = new Set<string>();
  const surface = getReachableExport(sourceFile, wantedNames);

  if (!surface) {
    collectRenderedBindings(sourceFile, sourceFile, renderedBindings);
    return renderedBindings;
  }

  for (const node of surface.nodes) {
    collectRenderedBindings(sourceFile, node, renderedBindings);
  }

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

const getShellCandidates = (project: ProjectDiscovery): string[] => {
  const candidates: string[] = [];

  if (project.versions.next && project.paths.appDir) {
    candidates.push(
      ...["layout.tsx", "layout.jsx", "layout.ts", "layout.js"].map(
        (fileName) => path.join(project.paths.appDir ?? "", fileName)
      )
    );
  }

  if (project.versions.next && project.paths.pagesDir) {
    candidates.push(
      ...["_app.tsx", "_app.jsx", "_app.ts", "_app.js"].map((fileName) =>
        path.join(project.paths.pagesDir ?? "", fileName)
      )
    );
  }

  if (project.versions.tanstackStart && project.paths.routesDir) {
    candidates.push(
      ...["__root.tsx", "__root.jsx", "__root.ts", "__root.js"].map(
        (fileName) => path.join(project.paths.routesDir ?? "", fileName)
      )
    );
  }

  if (project.paths.reactRouterRoot) {
    candidates.push(project.paths.reactRouterRoot);
  }

  if (project.versions.inertia && project.paths.inertiaPagesDir) {
    candidates.push(
      ...[
        "resources/js/app.tsx",
        "resources/js/app.jsx",
        "resources/js/ssr.tsx",
        "resources/js/layouts/app-layout.tsx",
        "resources/js/Layouts/AppLayout.tsx",
      ].map((fileName) => path.join(project.rootDir, fileName))
    );
  }

  if (candidates.length > 0) {
    return candidates;
  }

  if (project.paths.viteEntry) {
    return [project.paths.viteEntry];
  }

  return ["src/main.tsx", "src/main.jsx", "src/App.tsx", "src/App.jsx"].map(
    (fileName) => path.join(project.rootDir, fileName)
  );
};

const mountVisitKey = (filePath: string, names: ReadonlySet<string>): string =>
  `${filePath}\0${[...names].sort(compareCodeUnits).join("\0")}`;

const nestedLayoutPaths = (
  project: ProjectDiscovery,
  sourceFiles: SourceFile[]
): string[] => {
  const appDir = project.paths.appDir;

  if (!(project.versions.next && appDir)) {
    return [];
  }

  const layouts: string[] = [];

  for (const file of sourceFiles) {
    const relativePath = path.relative(appDir, file.path);

    if (
      relativePath !== "" &&
      !relativePath.startsWith("..") &&
      !path.isAbsolute(relativePath) &&
      LAYOUT_FILE_PATTERN.test(relativePath)
    ) {
      layouts.push(file.path);
    }
  }

  return layouts;
};

const enqueueMountFollowers = (
  current: PendingMount,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  filesByPath: Map<string, ParsedProjectFile>,
  pendingFiles: PendingMount[]
): void => {
  const currentFile = current.file;

  for (const reexport of getLocalReExports(
    currentFile.sourceFile,
    current.names
  )) {
    const reexportedFile = resolveLocalImport(
      reexport.moduleName,
      currentFile.file.path,
      project,
      resolver,
      filesByPath
    );

    if (reexportedFile) {
      pendingFiles.push({ file: reexportedFile, names: reexport.names });
    }
  }

  const renderedBindings = getRenderedBindings(
    currentFile.sourceFile,
    current.names
  );

  for (const reference of getImportReferences(currentFile.sourceFile)) {
    const names = new Set<string>();

    for (const localName of reference.localNames) {
      const importedName = renderedBindings.has(localName)
        ? reference.importedNames.get(localName)
        : undefined;

      if (importedName) {
        names.add(importedName);
      }
    }

    if (names.size === 0) {
      continue;
    }

    const importedFile = resolveLocalImport(
      reference.moduleName,
      currentFile.file.path,
      project,
      resolver,
      filesByPath
    );

    if (importedFile) {
      pendingFiles.push({ file: importedFile, names });
    }
  }
};

const findMountedComponentFiles = async (
  project: ProjectDiscovery,
  filesystemRoot: string,
  rootPaths?: readonly string[]
): Promise<Set<string>> => {
  const resolver = await getProjectModuleResolver(project, filesystemRoot);
  const sourceFiles = await getProjectSourceFiles(project);
  const parsedFiles = sourceFiles
    .filter((file) => SCRIPT_FILE_PATTERN.test(file.path))
    .map(parseSourceFile);
  const filesByPath = new Map(
    parsedFiles.map((file) => [path.resolve(file.file.path), file])
  );
  // Next renders every layout in the ancestor chain, not only the `<html>`
  // root. Caller-chosen roots stay exact.
  const startingPaths = [
    ...(rootPaths ?? getShellCandidates(project)),
    ...(rootPaths ? [] : nestedLayoutPaths(project, sourceFiles)),
  ];
  const shellExports = project.versions.next
    ? NEXT_LAYOUT_EXPORTS
    : ALL_EXPORTS;
  const pendingFiles: PendingMount[] = startingPaths.flatMap((candidate) => {
    const file = filesByPath.get(path.resolve(candidate));
    return file ? [{ file, names: shellExports }] : [];
  });
  const mountedFiles = new Set<string>();
  const visited = new Set<string>();

  // Index-based FIFO: `shift()` is O(n) per dequeue on large import graphs.
  for (let pendingIndex = 0; pendingIndex < pendingFiles.length; ) {
    const current = pendingFiles[pendingIndex] as PendingMount;
    pendingIndex += 1;
    const currentFile = current.file;
    const currentPath = path.resolve(currentFile.file.path);
    const visitKey = mountVisitKey(currentPath, current.names);

    if (visited.has(visitKey)) {
      continue;
    }

    visited.add(visitKey);
    mountedFiles.add(currentPath);
    enqueueMountFollowers(
      current,
      project,
      resolver,
      filesByPath,
      pendingFiles
    );
  }

  return mountedFiles;
};

const getMountedComponentFilePaths = (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<Set<string>> => {
  const cacheKey = path.resolve(filesystemRoot);
  const projectCache = mountedFilesCache.get(project) ?? new Map();
  const cachedFiles = projectCache.get(cacheKey);

  if (cachedFiles) {
    return cachedFiles;
  }

  const mountedFiles = findMountedComponentFiles(project, filesystemRoot);
  projectCache.set(cacheKey, mountedFiles);
  mountedFilesCache.set(project, projectCache);
  return mountedFiles;
};

/**
 * Uncached variant that starts from caller-chosen root files, e.g. nested
 * layouts that are not framework root shells.
 */
const getComponentFilePathsMountedFrom = (
  project: ProjectDiscovery,
  filesystemRoot: string,
  rootPaths: string[]
): Promise<Set<string>> =>
  findMountedComponentFiles(project, filesystemRoot, rootPaths);

export { getComponentFilePathsMountedFrom, getMountedComponentFilePaths };
