import path from "node:path";
import { parseProjectSourceFiles } from "../ast";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import { getProjectModuleResolver } from "../rules/module-resolution";
import { getComponentFilePathsMountedFrom } from "../rules/mounted-component-files";
import { getProjectSourceFiles } from "../rules/source-files";
import {
  type BoundaryCollector,
  createBoundaryCollector,
} from "./project-index/boundaries";
import { buildBridge, getBridgeNeighbourFiles } from "./project-index/bridge";
import { type FileCallScan, scanFileCalls } from "./project-index/calls";
import {
  collectHtmlMarks,
  MARK_PREFIX,
  walkFileElements,
} from "./project-index/elements";
import {
  createIndexedFile,
  type IndexedFile,
  UI_SDK_SPECIFIER_PREFIX,
} from "./project-index/files";
import { collectFileUiSdkImports, sortImports } from "./project-index/imports";
import { createModuleLinker, type ModuleLinker } from "./project-index/links";
import {
  buildLocalPartModules,
  createLocalPartModuleResolver,
  type LocalPartModules,
  serializeLocalPartModules,
} from "./project-index/local-modules";
import {
  type PrimitiveDirectory,
  readPartsMap,
} from "./project-index/parts-maps";
import { sortByLocation, toProjectPath } from "./project-index/paths";
import { readPrimitive } from "./project-index/primitives";
import {
  collectTagBindings,
  createTagResolver,
  type TagBinding,
} from "./project-index/tags";
import type {
  UiSdkImport,
  UiSdkIndex,
  UiSdkMark,
  UiSdkNativeControl,
  UiSdkPartsMap,
  UiSdkPrimitive,
} from "./project-index/types";

const HTML_FILE_PATTERN = /\.html$/;
const REACT_PACKAGE = "@ui-sdk/react";
const ROLE_ATTRIBUTE = "role=";
const ROUTER_LINK_EXPORTS: Readonly<Record<string, readonly string[]>> = {
  "@tanstack/react-router": ["Link"],
  "next/link": ["default"],
  "react-router": ["Link", "NavLink"],
  "react-router-dom": ["Link", "NavLink"],
};

const indexCache = new WeakMap<
  ProjectDiscovery,
  Map<string, Promise<UiSdkIndex>>
>();

const EMPTY_BRIDGE = {
  agents: [],
  exposures: [],
  modules: [],
  registrations: [],
  toolsUses: [],
} as const;

const createEmptyIndex = (declared: boolean): UiSdkIndex => ({
  boundaries: [],
  bridge: EMPTY_BRIDGE,
  detection: { declared, imported: false, reactImported: false },
  files: [],
  imports: [],
  localPartModules: [],
  marks: [],
  nativeControls: [],
  partInstances: [],
  partsMaps: [],
  primitives: [],
  resolveLocalPartModule: () => null,
  roleElements: [],
  routerLinks: [],
});

interface BuildState {
  readonly boundaries: BoundaryCollector;
  readonly files: readonly IndexedFile[];
  readonly linker: ModuleLinker;
  readonly scans: Map<IndexedFile, FileCallScan>;
}

const readPrimitives = (
  state: BuildState
): PrimitiveDirectory & { list: UiSdkPrimitive[] } => {
  const byCall = new Map();
  const byFile = new Map<IndexedFile, UiSdkPrimitive[]>();

  for (const [file, scan] of state.scans) {
    const primitives = scan.calls.definePrimitive.map((call) =>
      readPrimitive(file, call, state.boundaries)
    );
    for (const primitive of primitives) {
      byCall.set(primitive.ast.call, primitive);
    }
    if (primitives.length > 0) {
      byFile.set(file, primitives);
    }
  }

  return { byCall, byFile, list: sortByLocation([...byFile.values()].flat()) };
};

const readPartsMaps = (
  state: BuildState,
  primitives: PrimitiveDirectory
): UiSdkPartsMap[] =>
  sortByLocation(
    [...state.scans].flatMap(([file, scan]) =>
      scan.calls.createParts.map((call) =>
        readPartsMap(
          { boundaries: state.boundaries, linker: state.linker, primitives },
          file,
          call
        )
      )
    )
  );

const readImports = (state: BuildState): UiSdkImport[] =>
  sortImports(
    [...state.scans].flatMap(([file, scan]) =>
      file.mentionsUiSdk
        ? collectFileUiSdkImports(file, scan.dynamicImports)
        : []
    )
  );

interface ElementPlan {
  readonly bindings: Map<IndexedFile, Map<string, TagBinding>>;
  readonly mounted: Set<string>;
  readonly seeds: Set<string>;
}

const planElementWalk = async (
  project: ProjectDiscovery,
  filesystemRoot: string,
  state: BuildState,
  partsMaps: readonly UiSdkPartsMap[],
  localModules: LocalPartModules
): Promise<ElementPlan> => {
  const bindings = new Map<IndexedFile, Map<string, TagBinding>>();
  const seeds = new Set<string>();
  const context = { linker: state.linker, localModules };

  for (const file of state.files) {
    const fileMaps = partsMaps.filter(
      (partsMap) => partsMap.file === file.path
    );
    const fileBindings = collectTagBindings(file, fileMaps, context);

    if (fileBindings.size > 0) {
      bindings.set(file, fileBindings);
    }

    if (fileBindings.size > 0 || file.mentionsUiSdk) {
      seeds.add(file.absolutePath);
    }
  }

  const mounted =
    seeds.size > 0
      ? await getComponentFilePathsMountedFrom(project, filesystemRoot, [
          ...seeds,
        ])
      : new Set<string>();

  return {
    bindings,
    mounted: new Set([...mounted].map((filePath) => path.resolve(filePath))),
    seeds,
  };
};

type ElementRecords = ReturnType<typeof walkFileElements>;

/** Framework link components a file imports, by local name. */
const getRouterLinkNames = (file: IndexedFile): Map<string, string> => {
  const links = new Map<string, string>();

  for (const fileImport of file.imports) {
    const names = ROUTER_LINK_EXPORTS[fileImport.specifier];

    if (
      names &&
      fileImport.localName &&
      fileImport.importedName &&
      names.includes(fileImport.importedName)
    ) {
      links.set(fileImport.localName, fileImport.specifier);
    }
  }

  return links;
};

const getNativeOrigin = (
  file: IndexedFile,
  plan: ElementPlan
): UiSdkNativeControl["origin"] | null => {
  if (plan.seeds.has(file.absolutePath)) {
    return "imports-ui-sdk";
  }

  return plan.mounted.has(file.absolutePath) ? "rendered" : null;
};

const walkElements = (state: BuildState, plan: ElementPlan): ElementRecords => {
  const records: ElementRecords = {
    instances: [],
    marks: [],
    nativeControls: [],
    roleElements: [],
    routerLinks: [],
  };

  for (const file of state.files) {
    const bindings = plan.bindings.get(file);
    const nativeOrigin = getNativeOrigin(file, plan);
    const collectMarks = file.parsed.content.includes(MARK_PREFIX);
    const collectRoles = file.parsed.content.includes(ROLE_ATTRIBUTE);

    if (!(bindings || nativeOrigin || collectMarks || collectRoles)) {
      continue;
    }

    const result = walkFileElements({
      boundaries: state.boundaries,
      collectMarks,
      collectRoles,
      file,
      links: nativeOrigin ? getRouterLinkNames(file) : new Map(),
      nativeOrigin,
      tags: bindings ? createTagResolver(file, bindings) : null,
    });
    records.instances.push(...result.instances);
    records.marks.push(...result.marks);
    records.nativeControls.push(...result.nativeControls);
    records.roleElements.push(...result.roleElements);
    records.routerLinks.push(...result.routerLinks);
  }

  return records;
};

const readHtmlMarks = async (project: ProjectDiscovery): Promise<UiSdkMark[]> =>
  (await getProjectSourceFiles(project))
    .filter(
      (file) =>
        HTML_FILE_PATTERN.test(file.path) && file.content.includes(MARK_PREFIX)
    )
    .flatMap((file) =>
      collectHtmlMarks(
        toProjectPath(project.rootDir, path.resolve(file.path)),
        file.content
      )
    );

const scanFiles = (
  files: readonly IndexedFile[],
  scans: Map<IndexedFile, FileCallScan>
): void => {
  for (const file of files) {
    if (!scans.has(file)) {
      scans.set(file, scanFileCalls(file));
    }
  }
};

const buildUiSdkIndex = async (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<UiSdkIndex> => {
  const declared = Boolean(project.uiSdk);
  const sourceFiles = await getProjectSourceFiles(project);

  // Non-UI SDK projects stop here: a substring check over contents the scan
  // already holds, with no parse, walk or module resolution.
  if (
    !(
      declared ||
      sourceFiles.some((file) => file.content.includes(UI_SDK_SPECIFIER_PREFIX))
    )
  ) {
    return createEmptyIndex(declared);
  }

  const parsedFiles = await parseProjectSourceFiles(project);
  const resolver = await getProjectModuleResolver(project, filesystemRoot);
  const files = parsedFiles
    .map((parsed) => createIndexedFile(project.rootDir, parsed))
    .sort((left, right) => compareCodeUnits(left.path, right.path));
  const linker = createModuleLinker(project, resolver, files);
  const state: BuildState = {
    boundaries: createBoundaryCollector(),
    files,
    linker,
    scans: new Map(),
  };

  scanFiles(
    files.filter((file) => file.mentionsUiSdk),
    state.scans
  );
  scanFiles(getBridgeNeighbourFiles(files, state.scans, linker), state.scans);

  const imports = readImports(state);
  const primitives = readPrimitives(state);
  const partsMaps = readPartsMaps(state, primitives);
  const localModules = buildLocalPartModules(files, partsMaps, linker);
  const bridge = buildBridge(state);
  const plan = await planElementWalk(
    project,
    filesystemRoot,
    state,
    partsMaps,
    localModules
  );
  const elements = walkElements(state, plan);
  const htmlMarks = await readHtmlMarks(project);

  return {
    boundaries: state.boundaries.list(),
    bridge,
    detection: {
      declared,
      imported: imports.length > 0,
      reactImported: imports.some(
        (entry) => entry.packageName === REACT_PACKAGE
      ),
    },
    files: [...new Set(imports.map((entry) => entry.file))].sort(
      compareCodeUnits
    ),
    imports,
    localPartModules: serializeLocalPartModules(localModules),
    marks: sortByLocation([...elements.marks, ...htmlMarks]),
    nativeControls: sortByLocation(elements.nativeControls),
    partInstances: sortByLocation(elements.instances),
    partsMaps,
    primitives: primitives.list,
    roleElements: sortByLocation(elements.roleElements),
    routerLinks: sortByLocation(elements.routerLinks),
    resolveLocalPartModule: createLocalPartModuleResolver(
      project.rootDir,
      localModules,
      linker
    ),
  };
};

/**
 * The UI SDK project index (plan item I4), built once per project and
 * filesystem root from `parseProjectSourceFiles`, and shared by every UI SDK
 * rule. A project that neither declares nor imports UI SDK gets an empty
 * index without any source being parsed or walked.
 */
const getUiSdkIndex = (
  project: ProjectDiscovery,
  filesystemRoot: string
): Promise<UiSdkIndex> => {
  const cacheKey = path.resolve(filesystemRoot);
  const projectCache =
    indexCache.get(project) ?? new Map<string, Promise<UiSdkIndex>>();
  const cached = projectCache.get(cacheKey);

  if (cached) {
    return cached;
  }

  const index = buildUiSdkIndex(project, filesystemRoot);
  projectCache.set(cacheKey, index);
  indexCache.set(project, projectCache);
  return index;
};

export type {
  UiSdkAgentSite,
  UiSdkBoundary,
  UiSdkBoundaryReason,
  UiSdkBridge,
  UiSdkExposure,
  UiSdkImport,
  UiSdkIndex,
  UiSdkLocalPartModule,
  UiSdkMark,
  UiSdkNativeControl,
  UiSdkPartInstance,
  UiSdkPartRef,
  UiSdkPartsMap,
  UiSdkPrimitive,
  UiSdkRegisterToolsSite,
  UiSdkRoleElement,
  UiSdkRouterLink,
  UiSdkSlot,
} from "./project-index/types";
export { getUiSdkIndex };
