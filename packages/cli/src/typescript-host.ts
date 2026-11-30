import path from "node:path";
import {
  getParsedCommandLineOfConfigFile,
  type ParseConfigFileHost,
  type ParsedCommandLine,
  resolveProjectReferencePath,
  sys,
} from "typescript";

interface ConfinedTypeScriptHost extends ParseConfigFileHost {
  isPathAllowed: (candidatePath: string) => boolean;
  pathExists: (candidatePath: string) => boolean;
}

const isWithinRoot = (rootDir: string, candidatePath: string): boolean => {
  const relativePath = path.relative(rootDir, candidatePath);

  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
};

const createConfinedTypeScriptHost = (
  filesystemRoot: string
): ConfinedTypeScriptHost => {
  const resolvedRoot = path.resolve(filesystemRoot);
  const canonicalRoot = path.resolve(
    sys.realpath?.(resolvedRoot) ?? resolvedRoot
  );
  const isPathAllowed = (candidatePath: string): boolean => {
    const resolvedCandidate = path.resolve(candidatePath);
    const isLexicallyContained =
      isWithinRoot(resolvedRoot, resolvedCandidate) ||
      isWithinRoot(canonicalRoot, resolvedCandidate);

    if (!isLexicallyContained) {
      return false;
    }

    const canonicalCandidate = path.resolve(
      sys.realpath?.(resolvedCandidate) ?? resolvedCandidate
    );
    return isWithinRoot(canonicalRoot, canonicalCandidate);
  };
  const fileExists = (filePath: string): boolean =>
    isPathAllowed(filePath) && sys.fileExists(filePath);
  const directoryExists = (directoryPath: string): boolean =>
    isPathAllowed(directoryPath) && sys.directoryExists(directoryPath);

  return {
    directoryExists,
    fileExists,
    getCurrentDirectory: () => resolvedRoot,
    getDirectories: (directoryPath) =>
      directoryExists(directoryPath)
        ? sys.getDirectories(directoryPath).filter(isPathAllowed)
        : [],
    isPathAllowed,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
    pathExists: (candidatePath) =>
      fileExists(candidatePath) || directoryExists(candidatePath),
    readDirectory: () => [],
    readFile: (filePath) =>
      isPathAllowed(filePath) ? sys.readFile(filePath) : undefined,
    realpath: (candidatePath) =>
      isPathAllowed(candidatePath)
        ? (sys.realpath?.(candidatePath) ?? path.resolve(candidatePath))
        : path.resolve(candidatePath),
    useCaseSensitiveFileNames: sys.useCaseSensitiveFileNames,
  };
};

interface ParsedConfigFile {
  configPath: string;
  parsed: ParsedCommandLine;
}

/**
 * Parses a tsconfig/jsconfig through the confined host. A solution-style
 * root config (`"files": []` plus `references`) usually declares no
 * `paths` itself; TypeScript and bundlers then apply the mappings from the
 * referenced project configs. When the root config has no `paths`, the
 * first directly referenced config that defines them is used instead, in
 * declaration order. Referenced configs outside the scan boundary are
 * ignored like any other confined read.
 */
const parseConfigFollowingReferences = (
  configPath: string,
  host: ConfinedTypeScriptHost
): ParsedConfigFile | null => {
  const parsed = getParsedCommandLineOfConfigFile(configPath, {}, host);

  if (!parsed) {
    return null;
  }

  if (parsed.options.paths) {
    return { configPath, parsed };
  }

  for (const reference of parsed.projectReferences ?? []) {
    const referencePath = path.resolve(resolveProjectReferencePath(reference));

    if (!host.fileExists(referencePath)) {
      continue;
    }

    const referenced = getParsedCommandLineOfConfigFile(
      referencePath,
      {},
      host
    );

    if (referenced?.options.paths) {
      return { configPath: referencePath, parsed: referenced };
    }
  }

  return { configPath, parsed };
};

export type { ConfinedTypeScriptHost, ParsedConfigFile };
export { createConfinedTypeScriptHost, parseConfigFollowingReferences };
