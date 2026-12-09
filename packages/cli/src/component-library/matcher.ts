import { baseUiLibrary } from "./base-ui";
import { shadcnLibrary } from "./shadcn";
import {
  type ComponentLibrary,
  type ComponentLibraryId,
  type LibraryPart,
  type LocalPartModule,
  type LocalPartModuleResolver,
  type ModuleMatchContext,
  type RoleParts,
  SEMANTIC_ROLES,
  type SemanticRole,
} from "./types";
import { uiSdkLibrary } from "./ui-sdk";

const COMPONENT_LIBRARIES: Readonly<
  Record<ComponentLibraryId, ComponentLibrary>
> = {
  "base-ui": baseUiLibrary,
  shadcn: shadcnLibrary,
  "ui-sdk": uiSdkLibrary,
};

/** Libraries matched by exact package entry, which no other library shares. */
const PACKAGE_LIBRARIES: readonly ComponentLibrary[] = [
  uiSdkLibrary,
  baseUiLibrary,
];

interface ComponentModuleMatchContext extends ModuleMatchContext {
  /** The importing file's project-relative POSIX path. */
  readonly importerPath?: string;
  /**
   * Extension point for the I4 UI SDK project index (slice 4): resolves
   * project-local part modules such as `createParts` outputs. Consulted
   * only when `importerPath` is set.
   */
  readonly localPartModules?: LocalPartModuleResolver;
}

interface ComponentModuleMatch {
  readonly library: ComponentLibraryId;
  /**
   * For a local part module, its `filePath`, and the module's parts come
   * from `localModule.parts`. Otherwise the library's module key.
   */
  readonly localModule: LocalPartModule | null;
  readonly module: string;
}

/**
 * Which library's component module an import specifier names, if any.
 *
 * Order matters: package entries first (`@ui-sdk/react/dialog`,
 * `@base-ui/react/dialog`; exact, so never ambiguous), then local part
 * modules, then shadcn's `ui/<file>` convention and alias. shadcn comes last
 * because it matches any file in a `ui/` folder, including a UI SDK
 * project's `components/ui/dialog.tsx` that `createParts` builds.
 */
const matchComponentModule = (
  specifier: string,
  context: ComponentModuleMatchContext = {}
): ComponentModuleMatch | null => {
  for (const library of PACKAGE_LIBRARIES) {
    const module = library.resolveModule(specifier, context);
    if (module) {
      return { library: library.id, localModule: null, module };
    }
  }

  if (context.localPartModules && context.importerPath !== undefined) {
    const localModule = context.localPartModules(
      specifier,
      context.importerPath
    );
    if (localModule) {
      return {
        library: localModule.library,
        localModule,
        module: localModule.filePath,
      };
    }
  }

  const shadcnModule = shadcnLibrary.resolveModule(specifier, context);
  return shadcnModule
    ? { library: "shadcn", localModule: null, module: shadcnModule }
    : null;
};

const getComponentLibrary = (id: ComponentLibraryId): ComponentLibrary =>
  COMPONENT_LIBRARIES[id];

/** The parts that play `role` in a library, or `null` when it has none. */
const getRoleParts = (id: ComponentLibraryId, role: SemanticRole): RoleParts =>
  COMPONENT_LIBRARIES[id].roles[role];

const isSamePart = (left: LibraryPart, right: LibraryPart): boolean =>
  left.module === right.module && left.name === right.name;

/** Every role a library part plays, in `SEMANTIC_ROLES` order. */
const getPartRoles = (
  id: ComponentLibraryId,
  part: LibraryPart
): SemanticRole[] => {
  const { roles } = COMPONENT_LIBRARIES[id];
  return SEMANTIC_ROLES.filter(
    (role) =>
      roles[role]?.some((rolePart) => isSamePart(rolePart, part)) ?? false
  );
};

/**
 * Whether the part written as `name`, imported from `specifier`, plays
 * `role` in a library. `name` is the part's own JSX name (`DialogTitle`,
 * `Dialog.Title`), after any import renaming is undone.
 */
const isRolePart = ({
  context,
  library,
  name,
  role,
  specifier,
}: {
  context?: ModuleMatchContext;
  library: ComponentLibraryId;
  name: string;
  role: SemanticRole;
  specifier: string;
}): boolean => {
  const adapter = COMPONENT_LIBRARIES[library];
  return (
    adapter.roles[role]?.some(
      (part) =>
        part.name === name &&
        adapter.matchesModule(specifier, part.module, context)
    ) ?? false
  );
};

export type { ComponentModuleMatch, ComponentModuleMatchContext };
export {
  COMPONENT_LIBRARIES,
  getComponentLibrary,
  getPartRoles,
  getRoleParts,
  isRolePart,
  matchComponentModule,
};
