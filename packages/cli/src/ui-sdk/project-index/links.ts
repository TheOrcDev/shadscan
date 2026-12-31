import path from "node:path";
import type { ProjectDiscovery } from "../../discovery";
import {
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "../../rules/module-resolution";
import { type FileReExport, type IndexedFile, isUiSdkSpecifier } from "./files";

const EXTENSION_PATTERN = /\.[cm]?[jt]sx?$/;
const INDEX_STEM = "index";
const MAX_EXPORT_DEPTH = 8;

/**
 * A set of files a specifier may name. `stems` lets the linker skip a
 * specifier without resolving it when its last segment can't name any of
 * them: a module is always imported by its file name, or by its directory
 * for an `index` file.
 */
interface LinkTargets {
  readonly files: ReadonlySet<IndexedFile>;
  readonly stems: ReadonlySet<string>;
}

interface ModuleLinker {
  /** The indexed file at a project-relative POSIX path. */
  readonly fileAt: (projectPath: string) => IndexedFile | null;
  /**
   * The scanned file `specifier` names from `containingFile` (absolute), or
   * null. With `targets`, only files in it are returned, and specifiers that
   * can't name one are skipped without resolving.
   */
  readonly resolve: (
    containingFile: string,
    specifier: string,
    targets?: LinkTargets
  ) => IndexedFile | null;
}

const getFileStems = (file: IndexedFile): string[] => {
  const baseName = path.posix
    .basename(file.path)
    .replace(EXTENSION_PATTERN, "");

  return baseName === INDEX_STEM
    ? [baseName, path.posix.basename(path.posix.dirname(file.path))]
    : [baseName];
};

const createLinkTargets = (files: Iterable<IndexedFile>): LinkTargets => {
  const fileSet = new Set(files);
  const stems = new Set<string>();

  for (const file of fileSet) {
    for (const stem of getFileStems(file)) {
      stems.add(stem);
    }
  }

  return { files: fileSet, stems };
};

/** The last path segment of a specifier, without a script extension. */
const getSpecifierStem = (specifier: string): string | null => {
  const lastSegment = specifier.split("/").at(-1) ?? "";

  if (lastSegment === "" || lastSegment === "." || lastSegment === "..") {
    return null;
  }

  return lastSegment.replace(EXTENSION_PATTERN, "");
};

const couldNameTarget = (specifier: string, targets: LinkTargets): boolean => {
  if (targets.files.size === 0) {
    return false;
  }

  const stem = getSpecifierStem(specifier);
  return stem === null || targets.stems.has(stem);
};

const createModuleLinker = (
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver,
  files: readonly IndexedFile[]
): ModuleLinker => {
  const filesByAbsolutePath = new Map(
    files.map((file) => [file.absolutePath, file])
  );
  const filesByProjectPath = new Map(files.map((file) => [file.path, file]));
  const cache = new Map<string, IndexedFile | null>();

  const resolveAny = (
    containingFile: string,
    specifier: string
  ): IndexedFile | null => {
    const cacheKey = `${path.dirname(containingFile)}\0${specifier}`;

    if (cache.has(cacheKey)) {
      return cache.get(cacheKey) ?? null;
    }

    const resolvedPath = resolveProjectModulePath({
      containingFile,
      hasCandidate: (candidate) => filesByAbsolutePath.has(candidate),
      moduleName: specifier,
      project,
      resolver,
    });
    const resolved = resolvedPath
      ? (filesByAbsolutePath.get(resolvedPath) ?? null)
      : null;
    cache.set(cacheKey, resolved);
    return resolved;
  };

  return {
    fileAt: (projectPath) => filesByProjectPath.get(projectPath) ?? null,
    resolve: (containingFile, specifier, targets) => {
      if (isUiSdkSpecifier(specifier)) {
        return null;
      }

      if (targets && !couldNameTarget(specifier, targets)) {
        return null;
      }

      const resolved = resolveAny(containingFile, specifier);

      if (!resolved) {
        return null;
      }

      return !targets || targets.files.has(resolved) ? resolved : null;
    },
  };
};

/** The name a re-export reads from its module for `exportName`, or null. */
const getReExportedName = (
  reExport: FileReExport,
  exportName: string
): string | null => {
  if (reExport.kind === "all") {
    return exportName;
  }

  return reExport.exportName === exportName ? reExport.importedName : null;
};

type ExportLookup<Value> = (
  file: IndexedFile,
  exportName: string
) => Value | null;

/**
 * Finds what a module exports as `exportName`, following
 * `export { x } from`, `export * from` and import-then-export chains through
 * scanned files. `lookup` answers for names a file defines itself.
 */
const findExport = <Value>(
  linker: ModuleLinker,
  file: IndexedFile,
  exportName: string,
  lookup: ExportLookup<Value>,
  depth = 0
): Value | null => {
  if (depth > MAX_EXPORT_DEPTH) {
    return null;
  }

  const own = lookup(file, exportName);

  if (own !== null) {
    return own;
  }

  const follow = (specifier: string, name: string): Value | null => {
    const target = linker.resolve(file.absolutePath, specifier);
    return target ? findExport(linker, target, name, lookup, depth + 1) : null;
  };

  for (const [localName, exportNames] of file.localExports) {
    const imported = file.importsByLocal.get(localName);

    if (imported?.importedName && exportNames.includes(exportName)) {
      const found = follow(imported.specifier, imported.importedName);
      if (found !== null) {
        return found;
      }
    }
  }

  for (const reExport of file.reExports) {
    const name = getReExportedName(reExport, exportName);

    if (name !== null) {
      const found = follow(reExport.specifier, name);
      if (found !== null) {
        return found;
      }
    }
  }

  return null;
};

export type { LinkTargets, ModuleLinker };
export { createLinkTargets, createModuleLinker, findExport };
