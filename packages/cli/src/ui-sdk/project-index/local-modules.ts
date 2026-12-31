import path from "node:path";
import type {
  LibraryPart,
  LocalPartModule,
  LocalPartModuleResolver,
} from "../../component-library/types";
import { compareCodeUnits } from "../../deterministic-order";
import { getUiSdkComponent } from "../manifest";
import { type IndexedFile, isUiSdkSpecifier } from "./files";
import {
  createLinkTargets,
  type LinkTargets,
  type ModuleLinker,
} from "./links";
import type {
  UiSdkLocalPartModule,
  UiSdkPartRef,
  UiSdkPartsMap,
} from "./types";

const MAX_RE_EXPORT_ROUNDS = 8;
const DEFAULT_EXPORT = "default";

type ModuleParts = Map<string, UiSdkPartRef>;

/** A name a module exports from another module. */
interface ExportSource {
  readonly exportName: string | null;
  readonly importedName: string | null;
  readonly kind: "all" | "named" | "namespace";
  readonly specifier: string;
}

interface LocalPartModules {
  /** Each local part module, keyed by its file. */
  readonly byFile: ReadonlyMap<IndexedFile, ReadonlyMap<string, UiSdkPartRef>>;
  readonly targets: LinkTargets;
}

const getExportSources = (file: IndexedFile): ExportSource[] => {
  const sources: ExportSource[] = file.reExports
    .filter((reExport) => !reExport.typeOnly)
    .map((reExport) => ({
      exportName: reExport.exportName,
      importedName: reExport.importedName,
      kind: reExport.kind,
      specifier: reExport.specifier,
    }));

  for (const [localName, exportNames] of file.localExports) {
    const binding = file.importsByLocal.get(localName);

    if (!binding || binding.typeOnly || binding.kind === "side-effect") {
      continue;
    }

    for (const exportName of exportNames) {
      sources.push({
        exportName,
        importedName: binding.importedName,
        kind: binding.kind === "namespace" ? "namespace" : "named",
        specifier: binding.specifier,
      });
    }
  }

  return sources;
};

/** A module's exported parts, as a flat map; entries read the manifest. */
const getEntryParts = (entry: string): ModuleParts | null => {
  const component = getUiSdkComponent(entry);

  if (!component) {
    return null;
  }

  return new Map(
    component.parts.map((part) => [part, { entry, part, partsMap: null }])
  );
};

const setPart = (
  parts: ModuleParts,
  exportName: string,
  ref: UiSdkPartRef
): boolean => {
  if (parts.has(exportName)) {
    return false;
  }

  parts.set(exportName, ref);
  return true;
};

/** Adds what `source` re-exports from `from`; true when anything is new. */
const mergeExportSource = (
  parts: ModuleParts,
  source: ExportSource,
  from: ReadonlyMap<string, UiSdkPartRef>
): boolean => {
  let changed = false;

  for (const [name, ref] of from) {
    if (source.kind === "all" && name !== DEFAULT_EXPORT) {
      changed = setPart(parts, name, ref) || changed;
    } else if (source.kind === "namespace" && source.exportName) {
      changed = setPart(parts, `${source.exportName}.${name}`, ref) || changed;
    } else if (
      source.kind === "named" &&
      source.exportName &&
      source.importedName
    ) {
      if (name === source.importedName) {
        changed = setPart(parts, source.exportName, ref) || changed;
      } else if (name.startsWith(`${source.importedName}.`)) {
        const member = name.slice(source.importedName.length);
        changed =
          setPart(parts, `${source.exportName}${member}`, ref) || changed;
      }
    }
  }

  return changed;
};

const seedFromPartsMaps = (
  modules: Map<IndexedFile, ModuleParts>,
  partsMaps: readonly UiSdkPartsMap[],
  linker: ModuleLinker
): void => {
  for (const partsMap of partsMaps) {
    const file = linker.fileAt(partsMap.file);

    if (!file || partsMap.exports.length === 0) {
      continue;
    }

    const parts = modules.get(file) ?? new Map();

    for (const { exportName, part } of partsMap.exports) {
      setPart(parts, exportName, { entry: null, part, partsMap: partsMap.id });
    }

    modules.set(file, parts);
  }
};

/** The parts a re-export reads, from an entry or a known local module. */
const getSourceParts = (
  file: IndexedFile,
  source: ExportSource,
  modules: ReadonlyMap<IndexedFile, ModuleParts>,
  context: { linker: ModuleLinker; targets: LinkTargets }
): ReadonlyMap<string, UiSdkPartRef> | null => {
  if (isUiSdkSpecifier(source.specifier)) {
    return getEntryParts(source.specifier);
  }

  const target = context.linker.resolve(
    file.absolutePath,
    source.specifier,
    context.targets
  );
  return target && target !== file ? (modules.get(target) ?? null) : null;
};

/** One pass over the re-exporting files, growing `modules` in place. */
const runReExportRound = (
  modules: Map<IndexedFile, ModuleParts>,
  sourcesByFile: ReadonlyMap<IndexedFile, readonly ExportSource[]>,
  linker: ModuleLinker
): void => {
  const context = { linker, targets: createLinkTargets(modules.keys()) };

  for (const [file, sources] of sourcesByFile) {
    for (const source of sources) {
      const fromParts = getSourceParts(file, source, modules, context);

      if (!fromParts) {
        continue;
      }

      const parts = modules.get(file) ?? new Map();
      mergeExportSource(parts, source, fromParts);
      if (parts.size > 0) {
        modules.set(file, parts);
      }
    }
  }
};

const countParts = (modules: Map<IndexedFile, ModuleParts>): number => {
  let count = 0;
  for (const parts of modules.values()) {
    count += parts.size;
  }
  return count;
};

/**
 * Every project module whose exports are parts: `createParts` outputs, and
 * files that re-export UI SDK parts or other local part modules, followed
 * until nothing new is found.
 */
const buildLocalPartModules = (
  files: readonly IndexedFile[],
  partsMaps: readonly UiSdkPartsMap[],
  linker: ModuleLinker
): LocalPartModules => {
  const modules = new Map<IndexedFile, ModuleParts>();
  seedFromPartsMaps(modules, partsMaps, linker);

  const sourcesByFile = new Map<IndexedFile, ExportSource[]>();
  for (const file of files) {
    const sources = getExportSources(file);
    if (sources.length > 0) {
      sourcesByFile.set(file, sources);
    }
  }

  for (let round = 0; round < MAX_RE_EXPORT_ROUNDS; round += 1) {
    const before = countParts(modules);
    runReExportRound(modules, sourcesByFile, linker);
    if (countParts(modules) === before) {
      break;
    }
  }

  return { byFile: modules, targets: createLinkTargets(modules.keys()) };
};

const toLibraryPart = (ref: UiSdkPartRef): LibraryPart => ({
  module: ref.entry ?? ref.partsMap ?? "",
  name: ref.part,
});

/**
 * The component matcher's view of the local part modules. For a shipped
 * part, `LibraryPart.module` is its entry, so `getPartRoles` works on
 * re-exports; for a `createParts` output it's the parts map's id.
 */
const createLocalPartModuleResolver = (
  rootDir: string,
  modules: LocalPartModules,
  linker: ModuleLinker
): LocalPartModuleResolver => {
  const cache = new Map<IndexedFile, LocalPartModule>();

  const toLocalPartModule = (file: IndexedFile): LocalPartModule | null => {
    const parts = modules.byFile.get(file);

    if (!parts) {
      return null;
    }

    const cached = cache.get(file);
    if (cached) {
      return cached;
    }

    const localModule: LocalPartModule = {
      filePath: file.path,
      library: "ui-sdk",
      parts: new Map(
        [...parts]
          .sort(([left], [right]) => compareCodeUnits(left, right))
          .map(([name, ref]) => [name, toLibraryPart(ref)])
      ),
    };
    cache.set(file, localModule);
    return localModule;
  };

  return (specifier, importerPath) => {
    const importer = linker.fileAt(importerPath);
    const containingFile =
      importer?.absolutePath ??
      path.resolve(rootDir, ...importerPath.split("/"));
    const target = linker.resolve(containingFile, specifier, modules.targets);
    return target ? toLocalPartModule(target) : null;
  };
};

const serializeLocalPartModules = (
  modules: LocalPartModules
): UiSdkLocalPartModule[] =>
  [...modules.byFile]
    .map(([file, parts]) => ({
      file: file.path,
      parts: [...parts]
        .map(([exportName, ref]) => ({ ...ref, exportName }))
        .sort((left, right) =>
          compareCodeUnits(left.exportName, right.exportName)
        ),
    }))
    .sort((left, right) => compareCodeUnits(left.file, right.file));

export type { LocalPartModules, ModuleParts };
export {
  buildLocalPartModules,
  createLocalPartModuleResolver,
  getEntryParts,
  serializeLocalPartModules,
};
