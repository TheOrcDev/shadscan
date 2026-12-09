/**
 * The component-library layer (plan item I2). Rules ask about **semantic
 * roles** ("a dialog title", "a menu item") instead of a library's part
 * names, and each adapter says which of its parts plays each role and which
 * import specifiers name its modules.
 */

/**
 * Every semantic role a rule can ask for. A role names what a part does, not
 * what a library calls it: `dialog-title` is shadcn's `DialogTitle`, Base
 * UI's `Dialog.Title` and UI SDK's `DialogTitle`.
 */
const SEMANTIC_ROLES = [
  "dialog",
  "dialog-title",
  "dialog-close",
  "alert-dialog",
  "drawer",
  "menu",
  "menu-item",
  "select",
  "select-item",
  "combobox",
  "command",
  "toast-region",
  "field",
  "field-label",
  "field-error",
  "tabs",
  "accordion",
  "navigation-menu",
  "tooltip",
  "button",
  "input",
  "textarea",
  "checkbox",
  "switch",
  "slider",
] as const;

type SemanticRole = (typeof SEMANTIC_ROLES)[number];

type ComponentLibraryId = "base-ui" | "shadcn" | "ui-sdk";

/**
 * One part a library exports.
 *
 * - `module` is the adapter's module key. For shadcn it's the `ui/` file
 *   name (`dialog`, which `components/ui/dialog.tsx` defines and
 *   `@/components/ui/dialog` imports). For package libraries it's the full
 *   entry specifier (`@base-ui/react/dialog`, `@ui-sdk/react/dialog`), since
 *   some part names are exported by more than one entry.
 * - `name` is the JSX tag the part is written as when its export is
 *   imported under its own name: `DialogTitle`, or `Dialog.Title` for a Base
 *   UI namespace export. The text before the first `.` is the export name.
 */
interface LibraryPart {
  readonly module: string;
  readonly name: string;
}

/**
 * The parts that play a role, or `null` when the library has no part for
 * it. `null` is deliberate: a rule must treat "this library can't express
 * the role" differently from "the part wasn't found".
 */
type RoleParts = readonly [LibraryPart, ...LibraryPart[]] | null;

type RoleTable = Readonly<Record<SemanticRole, RoleParts>>;

interface ModuleMatchContext {
  /** `components.json` `aliases.ui`. Only the shadcn adapter reads it. */
  readonly uiAlias?: string | undefined;
}

interface ComponentLibrary {
  readonly id: ComponentLibraryId;
  /**
   * Whether a scanned source file is the project's own copy of `module`
   * (shadcn's `components/ui/dialog.tsx`). Package libraries never match:
   * their sources live in `node_modules`, which scans don't read.
   */
  readonly isModuleSourceFile: (filePath: string, module: string) => boolean;
  /** Whether an import specifier imports `module`. */
  readonly matchesModule: (
    specifier: string,
    module: string,
    context?: ModuleMatchContext
  ) => boolean;
  /**
   * The parts a module exports, when the library publishes a fixed list
   * (UI SDK, through the generated manifest). `null` when the list isn't
   * known statically: shadcn modules are project-owned files, and Base UI
   * isn't vendored.
   */
  readonly modulePartNames: (module: string) => readonly string[] | null;
  /** Display name for messages ("shadcn/ui", "Base UI", "UI SDK"). */
  readonly name: string;
  /**
   * The module key an import specifier names, or `null` when the specifier
   * isn't one of this library's component modules.
   */
  readonly resolveModule: (
    specifier: string,
    context?: ModuleMatchContext
  ) => string | null;
  readonly roles: RoleTable;
}

/**
 * A project-local module whose exports are a library's parts: a UI SDK
 * `createParts(primitive, { … })` output, or a file that re-exports parts
 * under new names. The I4 UI SDK project index (slice 4) builds these; this
 * layer only defines the shape.
 */
interface LocalPartModule {
  /** Project-relative POSIX path of the module file. */
  readonly filePath: string;
  readonly library: ComponentLibraryId;
  /** Each exported name that is a part, mapped to the part it is. */
  readonly parts: ReadonlyMap<string, LibraryPart>;
}

/**
 * Looks up the local part module an import specifier names, resolving a
 * relative or aliased specifier from `importerPath` (the importing file's
 * project-relative POSIX path). Returns `null` for any other module.
 */
type LocalPartModuleResolver = (
  specifier: string,
  importerPath: string
) => LocalPartModule | null;

export type {
  ComponentLibrary,
  ComponentLibraryId,
  LibraryPart,
  LocalPartModule,
  LocalPartModuleResolver,
  ModuleMatchContext,
  RoleParts,
  RoleTable,
  SemanticRole,
};
export { SEMANTIC_ROLES };
