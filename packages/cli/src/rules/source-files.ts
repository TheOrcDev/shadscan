import { lstat, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";
import {
  type CompilerOptions,
  getParsedCommandLineOfConfigFile,
  preProcessFile,
  resolveModuleName,
} from "typescript";
import type { AuditContext } from "../audit";
import { MODULE_CANDIDATE_SUFFIXES } from "../component-render-graph/constants";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import { SCAN_SOURCE_LIMITS } from "../source-requirements";
import {
  type ConfinedTypeScriptHost,
  createConfinedTypeScriptHost,
} from "../typescript-host";

interface SourceFile {
  content: string;
  path: string;
}

interface SafeFile {
  path: string;
  readPath: string;
  size: number;
}

interface SafeFileSearch {
  canonicalRoot: string | null;
  files: SafeFile[];
  skippedUnsafe: number;
  truncated: boolean;
}

const SOURCE_PATTERNS = [
  "*.{js,jsx,ts,tsx}",
  // Vite also loads ESM/CJS-specific config extensions; their resolve.alias
  // entries feed module resolution, so they must be indexed like vite.config.ts.
  "vite.config.{cjs,cts,mjs,mts}",
  "app/**/*.{js,jsx,ts,tsx}",
  "pages/**/*.{js,jsx,ts,tsx}",
  "resources/js/**/*.{js,jsx,ts,tsx}",
  "src/**/*.{js,jsx,ts,tsx}",
  // Astro templates are read as text for document-shell and island checks;
  // the AST loader's script filter keeps them out of the TypeScript parser.
  "src/**/*.astro",
  "components/**/*.{js,jsx,ts,tsx}",
  "lib/**/*.{js,jsx,ts,tsx}",
  "hooks/**/*.{js,jsx,ts,tsx}",
  "index.html",
];
const STYLE_PATTERNS = [
  "*.css",
  "app/**/*.css",
  "components/**/*.css",
  "resources/css/**/*.css",
  "src/**/*.css",
  "styles/**/*.css",
];
const APP_NON_PAGE_SOURCE_PATTERN =
  /(?:^|[/\\])(?:src[/\\])?app[/\\](?:.*[/\\])?(?:apple-icon|icon|opengraph-image|route|twitter-image)\.[cm]?[jt]sx?$/i;
const PAGES_API_SOURCE_PATTERN =
  /(?:^|[/\\])(?:src[/\\])?pages[/\\]api[/\\].+\.[cm]?[jt]sx?$/i;
const PROJECT_IGNORES = [
  "**/.astro/**",
  "**/.next/**",
  "**/__fixtures__/**",
  "**/__mocks__/**",
  "**/__tests__/**",
  "**/coverage/**",
  "**/dist/**",
  "**/fixtures/**",
  "**/generated/**",
  "**/node_modules/**",
  "**/routeTree.gen.ts",
  "**/vendor/**",
  "**/*.{spec,test}.{js,jsx,ts,tsx}",
  "**/*.stories.{js,jsx,ts,tsx}",
  "**/*.generated.{js,jsx,ts,tsx}",
];
// Same exclusions as PROJECT_IGNORES, applied to one resolved path. Import
// discovery cannot ask the globber, which drops ignored files before a
// caller can name them.
const IGNORED_DIRECTORY_NAMES = new Set([
  ".astro",
  ".next",
  "__fixtures__",
  "__mocks__",
  "__tests__",
  "coverage",
  "dist",
  "fixtures",
  "generated",
  "node_modules",
  "vendor",
]);
const IGNORED_FILE_PATTERN =
  /(?:^|\/)routeTree\.gen\.ts$|\.(?:spec|test)\.(?:js|jsx|ts|tsx)$|\.stories\.(?:js|jsx|ts|tsx)$|\.generated\.(?:js|jsx|ts|tsx)$/;
const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const TYPE_ONLY_SPECIFIER_PATTERN =
  /(?:import|export)\s+type\b[\s\S]*?\bfrom\s*["']([^"']+)["']/g;
const JAVASCRIPT_SPECIFIER_PATTERN = /\.(?:js|jsx)$/;
const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`;
const MAX_PROJECT_FILES = SCAN_SOURCE_LIMITS.maxFiles;
const MAX_SOURCE_FILE_BYTES = SCAN_SOURCE_LIMITS.maxFileBytes;
const MAX_TOTAL_SOURCE_BYTES = SCAN_SOURCE_LIMITS.maxTotalBytes;
// Bounded so large repositories do not exhaust file descriptors, while still
// overlapping filesystem latency. Results are always consumed in input order.
const FILE_IO_CONCURRENCY = 16;
const sourceFileCache = new WeakMap<ProjectDiscovery, Promise<SourceFile[]>>();
const styleFileCache = new WeakMap<ProjectDiscovery, Promise<SourceFile[]>>();

const appendWarning = (project: ProjectDiscovery, warning: string): void => {
  project.sourceCoverage = "partial";

  if (!project.warnings.includes(warning)) {
    project.warnings.push(warning);
  }
};

const isWithinRoot = (rootDir: string, candidatePath: string): boolean => {
  const relativePath = path.relative(rootDir, candidatePath);

  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
};

/**
 * Maps `items` with at most `concurrency` callbacks in flight. The result
 * array preserves input order, so callers stay deterministic regardless of
 * which filesystem operation settles first.
 */
const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  concurrency: number,
  callback: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = Array.from({ length: items.length });
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await callback(items[index] as T);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker)
  );
  return results;
};

const getCanonicalRoot = async (rootDir: string): Promise<string | null> => {
  try {
    return await realpath(rootDir);
  } catch {
    return null;
  }
};

const resolveSafeFile = async (
  canonicalRoot: string,
  filePath: string
): Promise<SafeFile | null> => {
  try {
    const fileStats = await lstat(filePath);

    if (!fileStats.isFile() || fileStats.isSymbolicLink()) {
      return null;
    }

    const canonicalFile = await realpath(filePath);

    if (!isWithinRoot(canonicalRoot, canonicalFile)) {
      return null;
    }

    const canonicalStats = await stat(canonicalFile);

    if (!canonicalStats.isFile()) {
      return null;
    }

    return {
      path: filePath,
      readPath: canonicalFile,
      size: canonicalStats.size,
    };
  } catch {
    return null;
  }
};

const findSafeFiles = async (
  rootDir: string,
  patterns: string[],
  deep?: number
): Promise<SafeFileSearch> => {
  const candidates = await glob(patterns, {
    absolute: true,
    cwd: rootDir,
    deep,
    followSymbolicLinks: false,
    ignore: PROJECT_IGNORES,
    onlyFiles: true,
  });
  const sortedCandidates = candidates.sort(compareCodeUnits);
  const canonicalRoot = await getCanonicalRoot(rootDir);
  const files: SafeFile[] = [];
  let skippedUnsafe = 0;

  if (!canonicalRoot) {
    return {
      canonicalRoot,
      files,
      skippedUnsafe: sortedCandidates.length,
      truncated: false,
    };
  }

  // Validate candidates in fixed-size batches so the file cap is applied in
  // sorted order exactly as a sequential walk would, without validating far
  // past the cap.
  for (
    let batchStart = 0;
    batchStart < sortedCandidates.length;
    batchStart += FILE_IO_CONCURRENCY
  ) {
    const batch = sortedCandidates.slice(
      batchStart,
      batchStart + FILE_IO_CONCURRENCY
    );
    const safeFiles = await mapWithConcurrency(
      batch,
      FILE_IO_CONCURRENCY,
      (candidate) => resolveSafeFile(canonicalRoot, candidate)
    );

    for (const safeFile of safeFiles) {
      if (files.length === MAX_PROJECT_FILES) {
        return { canonicalRoot, files, skippedUnsafe, truncated: true };
      }

      if (safeFile) {
        files.push(safeFile);
      } else {
        skippedUnsafe += 1;
      }
    }
  }

  return { canonicalRoot, files, skippedUnsafe, truncated: false };
};

const fileExists = async (filePath: string): Promise<boolean> => {
  try {
    const fileStats = await lstat(filePath);
    return fileStats.isFile() && !fileStats.isSymbolicLink();
  } catch {
    return false;
  }
};

const getTextLineNumber = (
  content: string,
  pattern: RegExp
): number | undefined => {
  pattern.lastIndex = 0;
  const match = pattern.exec(content);
  pattern.lastIndex = 0;

  if (!match || match.index < 0) {
    return;
  }

  return content.slice(0, match.index).split("\n").length;
};

const isNonPageSourcePath = (filePath: string): boolean =>
  APP_NON_PAGE_SOURCE_PATTERN.test(filePath) ||
  PAGES_API_SOURCE_PATTERN.test(filePath);

const loadSourceFiles = async (
  project: ProjectDiscovery,
  patterns: string[],
  kind: "source" | "style"
): Promise<{ canonicalRoot: string | null; files: SourceFile[] }> => {
  const search = await findSafeFiles(project.rootDir, patterns);
  const filesToRead: SafeFile[] = [];
  let skippedLarge = 0;
  let skippedForBudget = 0;
  let totalBytes = 0;

  for (const file of search.files) {
    if (file.size > MAX_SOURCE_FILE_BYTES) {
      skippedLarge += 1;
      continue;
    }

    if (totalBytes + file.size > MAX_TOTAL_SOURCE_BYTES) {
      skippedForBudget += 1;
      continue;
    }

    filesToRead.push(file);
    totalBytes += file.size;
  }

  const sourceFiles = await mapWithConcurrency(
    filesToRead,
    FILE_IO_CONCURRENCY,
    async (file): Promise<SourceFile> => ({
      content: await readFile(file.readPath, "utf8"),
      path: file.path,
    })
  );

  if (search.truncated) {
    appendWarning(
      project,
      `${kind} discovery was limited to ${MAX_PROJECT_FILES} files.`
    );
  }

  if (search.skippedUnsafe > 0) {
    appendWarning(
      project,
      `Skipped ${search.skippedUnsafe} unsafe ${kind} path(s).`
    );
  }

  if (skippedLarge > 0) {
    appendWarning(
      project,
      `Skipped ${skippedLarge} ${kind} file(s) larger than 2 MiB.`
    );
  }

  if (skippedForBudget > 0) {
    appendWarning(
      project,
      `Skipped ${skippedForBudget} ${kind} file(s) after the 50 MiB read limit.`
    );
  }

  return { canonicalRoot: search.canonicalRoot, files: sourceFiles };
};

const isIgnoredProjectPath = (relativePath: string): boolean => {
  const normalized = relativePath.split(path.sep).join("/");

  if (
    normalized
      .split("/")
      .some((segment) => IGNORED_DIRECTORY_NAMES.has(segment))
  ) {
    return true;
  }

  return IGNORED_FILE_PATTERN.test(normalized);
};

const readDiscoveryCompilerOptions = (
  project: ProjectDiscovery,
  host: ConfinedTypeScriptHost
): CompilerOptions | null => {
  if (!project.paths.tsconfig) {
    return null;
  }

  return (
    getParsedCommandLineOfConfigFile(project.paths.tsconfig, {}, host)
      ?.options ?? null
  );
};

const specifierMatchesTsconfigPaths = (
  moduleName: string,
  compilerOptions: CompilerOptions | null
): boolean => {
  const paths = compilerOptions?.paths;

  if (!paths) {
    return false;
  }

  return Object.keys(paths).some((pattern) => {
    const star = pattern.indexOf("*");
    const prefix = star === -1 ? pattern : pattern.slice(0, star);
    return prefix.length > 0 && moduleName.startsWith(prefix);
  });
};

const lexicalProjectPath = (
  candidatePath: string,
  projectRoot: string,
  canonicalRoot: string
): string | null => {
  const fromRoot = path.relative(projectRoot, candidatePath);

  if (!(fromRoot.startsWith("..") || path.isAbsolute(fromRoot))) {
    return candidatePath;
  }

  // TypeScript's resolver returns a realpath. macOS temp dirs alias
  // `/var` to `/private/var`, so map that back onto the scan root.
  const fromCanonical = path.relative(canonicalRoot, candidatePath);

  if (fromCanonical.startsWith("..") || path.isAbsolute(fromCanonical)) {
    return null;
  }

  return path.resolve(projectRoot, fromCanonical);
};

const acceptReachableFile = async (
  candidatePath: string,
  projectRoot: string,
  canonicalRoot: string
): Promise<SafeFile | null> => {
  const lexicalPath = lexicalProjectPath(
    candidatePath,
    projectRoot,
    canonicalRoot
  );

  if (!(lexicalPath && SCRIPT_FILE_PATTERN.test(lexicalPath))) {
    return null;
  }

  const relativePath = path.relative(projectRoot, lexicalPath);

  if (isIgnoredProjectPath(relativePath)) {
    return null;
  }

  return await resolveSafeFile(canonicalRoot, lexicalPath);
};

const findCandidateFile = async (
  basePath: string,
  projectRoot: string,
  canonicalRoot: string
): Promise<SafeFile | null> => {
  for (const suffix of MODULE_CANDIDATE_SUFFIXES) {
    const safeFile = await acceptReachableFile(
      path.resolve(`${basePath}${suffix}`),
      projectRoot,
      canonicalRoot
    );

    if (safeFile) {
      return safeFile;
    }
  }

  return null;
};

const resolveReachableSpecifier = async (
  moduleName: string,
  containingFile: string,
  project: ProjectDiscovery,
  canonicalRoot: string,
  host: ConfinedTypeScriptHost,
  compilerOptions: CompilerOptions | null
): Promise<SafeFile | null> => {
  const relative = moduleName.startsWith(".") || moduleName.startsWith("@/");
  const usesPaths = specifierMatchesTsconfigPaths(moduleName, compilerOptions);

  if (!(relative || usesPaths)) {
    return null;
  }

  if (usesPaths && compilerOptions) {
    const resolvedFileName = resolveModuleName(
      moduleName,
      containingFile,
      compilerOptions,
      host
    ).resolvedModule?.resolvedFileName;

    if (
      resolvedFileName &&
      host.isPathAllowed(resolvedFileName) &&
      !resolvedFileName.includes(NODE_MODULES_SEGMENT)
    ) {
      const safeFile = await acceptReachableFile(
        path.resolve(resolvedFileName),
        project.rootDir,
        canonicalRoot
      );

      if (safeFile) {
        return safeFile;
      }
    }
  }

  if (moduleName.startsWith(".")) {
    const basePath = path.resolve(path.dirname(containingFile), moduleName);
    const exact = await findCandidateFile(
      basePath,
      project.rootDir,
      canonicalRoot
    );

    if (exact) {
      return exact;
    }

    // `import "./control.js"` is the TypeScript source `control.tsx` when
    // the compiled file is not on disk. Suffix search only appends, so retry
    // the stem.
    if (JAVASCRIPT_SPECIFIER_PATTERN.test(moduleName)) {
      return findCandidateFile(
        path.resolve(
          path.dirname(containingFile),
          moduleName.replace(JAVASCRIPT_SPECIFIER_PATTERN, "")
        ),
        project.rootDir,
        canonicalRoot
      );
    }

    return null;
  }

  if (moduleName.startsWith("@/")) {
    return findCandidateFile(
      path.resolve(project.rootDir, moduleName.slice(2)),
      project.rootDir,
      canonicalRoot
    );
  }

  return null;
};

const valueSpecifiers = (content: string): string[] => {
  const typeOnlyCounts = new Map<string, number>();

  for (const match of content.matchAll(TYPE_ONLY_SPECIFIER_PATTERN)) {
    const specifier = match[1] ?? "";
    typeOnlyCounts.set(specifier, (typeOnlyCounts.get(specifier) ?? 0) + 1);
  }

  const counts = new Map<string, number>();

  for (const imported of preProcessFile(content, true, true).importedFiles) {
    counts.set(imported.fileName, (counts.get(imported.fileName) ?? 0) + 1);
  }

  return [...counts].flatMap(([specifier, count]) =>
    count > (typeOnlyCounts.get(specifier) ?? 0) ? [specifier] : []
  );
};

// ponytail: Vite-only aliases are not applied here. Relative specifiers,
// `@/`, and tsconfig `paths` cover shared UI packages. Calling
// getProjectModuleResolver from this loader deadlocks: it parses the source
// set this function is still building. Upgrade path: merge vite aliases the
// way module-resolution does, from the vite config alone.
const loadImportedSourceFiles = async (
  project: ProjectDiscovery
): Promise<SourceFile[]> => {
  const loaded = await loadSourceFiles(project, SOURCE_PATTERNS, "source");
  const { canonicalRoot } = loaded;
  const files = loaded.files;

  if (!canonicalRoot) {
    return files;
  }

  const host = createConfinedTypeScriptHost(project.rootDir);
  const compilerOptions = readDiscoveryCompilerOptions(project, host);
  const seen = new Set(files.map((file) => path.resolve(file.path)));
  let totalBytes = files.reduce(
    (total, file) => total + Buffer.byteLength(file.content),
    0
  );
  let budgetWarned = false;

  for (const file of files) {
    if (!SCRIPT_FILE_PATTERN.test(file.path)) {
      continue;
    }

    for (const specifier of valueSpecifiers(file.content)) {
      const safeFile = await resolveReachableSpecifier(
        specifier,
        file.path,
        project,
        canonicalRoot,
        host,
        compilerOptions
      );

      if (!safeFile) {
        continue;
      }

      const resolvedPath = path.resolve(safeFile.path);

      if (seen.has(resolvedPath)) {
        continue;
      }

      seen.add(resolvedPath);

      if (
        safeFile.size > MAX_SOURCE_FILE_BYTES ||
        files.length >= MAX_PROJECT_FILES ||
        totalBytes + safeFile.size > MAX_TOTAL_SOURCE_BYTES
      ) {
        if (!budgetWarned) {
          budgetWarned = true;
          appendWarning(
            project,
            "Imported source discovery reached the file or byte read limit."
          );
        }

        continue;
      }

      files.push({
        content: await readFile(safeFile.readPath, "utf8"),
        path: safeFile.path,
      });
      totalBytes += safeFile.size;
    }
  }

  files.sort((left, right) => compareCodeUnits(left.path, right.path));
  return files;
};

const readProjectSourceFile = async (
  project: ProjectDiscovery,
  filePath: string
): Promise<SourceFile | null> => {
  const canonicalRoot = await getCanonicalRoot(project.rootDir);
  const safeFile = canonicalRoot
    ? await resolveSafeFile(canonicalRoot, filePath)
    : null;

  if (!safeFile) {
    return null;
  }

  if (safeFile.size > MAX_SOURCE_FILE_BYTES) {
    appendWarning(project, "Skipped a project file larger than 2 MiB.");
    return null;
  }

  return {
    content: await readFile(safeFile.readPath, "utf8"),
    path: safeFile.path,
  };
};

const getProjectSourceFiles = (
  project: ProjectDiscovery
): Promise<SourceFile[]> => {
  const cachedFiles = sourceFileCache.get(project);

  if (cachedFiles) {
    return cachedFiles;
  }

  const files = loadImportedSourceFiles(project);
  sourceFileCache.set(project, files);
  return files;
};

const getProjectStyleFiles = (
  project: ProjectDiscovery
): Promise<SourceFile[]> => {
  const cachedFiles = styleFileCache.get(project);

  if (cachedFiles) {
    return cachedFiles;
  }

  const files = loadSourceFiles(project, STYLE_PATTERNS, "style").then(
    (loaded) => loaded.files
  );
  styleFileCache.set(project, files);
  return files;
};

const findSourceMatch = async (
  project: ProjectDiscovery,
  pattern: RegExp
): Promise<{ file: SourceFile; line: number } | null> => {
  const files = await getProjectSourceFiles(project);

  for (const file of files) {
    const line = getTextLineNumber(file.content, pattern);

    if (line !== undefined) {
      return { file, line };
    }
  }

  return null;
};

const findFiles = async (
  rootDir: string,
  patterns: string[],
  deep?: number
): Promise<string[]> => {
  const search = await findSafeFiles(rootDir, patterns, deep);
  return search.files.map((file) => file.path);
};

const getAppRelativePatterns = (
  context: AuditContext,
  fileName: string
): string[] => {
  const appDir = context.project.paths.appDir;

  if (!appDir) {
    return [];
  }

  const relativeAppDir = path.relative(context.project.rootDir, appDir);
  const globAppDir = relativeAppDir.split(path.sep).join("/");
  return [
    path.posix.join(globAppDir, fileName),
    path.posix.join(globAppDir, "**", fileName),
  ];
};

export type { SourceFile };
export {
  fileExists,
  findFiles,
  findSourceMatch,
  getAppRelativePatterns,
  getProjectSourceFiles,
  getProjectStyleFiles,
  getTextLineNumber,
  isNonPageSourcePath,
  readProjectSourceFile,
};
