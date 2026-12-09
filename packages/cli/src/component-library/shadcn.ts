import type {
  ComponentLibrary,
  LibraryPart,
  ModuleMatchContext,
  RoleTable,
} from "./types";

/**
 * shadcn/ui: components copied into the project's `ui/` folder, imported as
 * `…/ui/<file>` (or `…/ui/components/<file>`) or through `components.json`'s
 * `aliases.ui`. It covers Radix- and Base UI-based shadcn alike: both styles
 * export the same part names from the same files. Part names were checked
 * against the `new-york-v4` registry items.
 */

const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
const UI_MODULE_SPECIFIER_PATTERN = /(?:^|\/)ui\/(?:components\/)?([^/]+)$/;

const specifierPatterns = new Map<string, RegExp>();
const sourceFilePatterns = new Map<string, RegExp>();

const escapeModuleFile = (moduleFile: string): string =>
  moduleFile.replaceAll(REGEXP_SPECIAL_CHARACTERS, "\\$&");

const getCachedPattern = (
  cache: Map<string, RegExp>,
  moduleFile: string,
  createSource: (escapedModuleFile: string) => string
): RegExp => {
  let pattern = cache.get(moduleFile);
  if (!pattern) {
    pattern = new RegExp(createSource(escapeModuleFile(moduleFile)));
    cache.set(moduleFile, pattern);
  }
  return pattern;
};

const normalizeUiAlias = (uiAlias: string): string =>
  uiAlias.endsWith("/") ? uiAlias.slice(0, -1) : uiAlias;

/**
 * Whether `moduleName` imports the shadcn `ui/<moduleFile>` module, by the
 * `ui/` path convention or the `components.json` ui alias.
 */
const isShadcnUiModule = (
  moduleName: string,
  uiAlias: string | undefined,
  moduleFile: string
): boolean => {
  const uiPathPattern = getCachedPattern(
    specifierPatterns,
    moduleFile,
    (escaped) => `(?:^|/)ui/(?:components/)?${escaped}$`
  );
  if (uiPathPattern.test(moduleName)) {
    return true;
  }

  if (!uiAlias) {
    return false;
  }

  return moduleName === `${normalizeUiAlias(uiAlias)}/${moduleFile}`;
};

/** Whether a scanned file is the project's `ui/<moduleFile>` source. */
const isShadcnUiSourceFile = (filePath: string, moduleFile: string): boolean =>
  getCachedPattern(
    sourceFilePatterns,
    moduleFile,
    (escaped) => `(?:^|/)ui/(?:components/)?${escaped}\\.(?:tsx|jsx|ts|js)$`
  ).test(filePath);

/**
 * The `ui/` file an import specifier names. The path convention wins over
 * the alias, so `@/components/ui/dialog` is `dialog` under any alias. Every
 * result satisfies `isShadcnUiModule` for the same specifier and alias.
 */
const resolveShadcnUiModule = (
  specifier: string,
  context: ModuleMatchContext = {}
): string | null => {
  const conventional = UI_MODULE_SPECIFIER_PATTERN.exec(specifier)?.[1];
  if (conventional) {
    return conventional;
  }

  if (!context.uiAlias) {
    return null;
  }

  const prefix = `${normalizeUiAlias(context.uiAlias)}/`;
  if (!specifier.startsWith(prefix)) {
    return null;
  }

  const moduleFile = specifier.slice(prefix.length);
  return moduleFile.length > 0 ? moduleFile : null;
};

const part = (module: string, name: string): LibraryPart => ({ module, name });

/**
 * Where shadcn has two families for a role (the `field` and react-hook-form
 * `form` modules, `drawer` and `sheet`), both are listed, primary first.
 */
const SHADCN_ROLES: RoleTable = {
  accordion: [part("accordion", "Accordion")],
  "alert-dialog": [part("alert-dialog", "AlertDialog")],
  button: [part("button", "Button")],
  checkbox: [part("checkbox", "Checkbox")],
  combobox: [part("combobox", "Combobox")],
  command: [part("command", "Command")],
  dialog: [part("dialog", "Dialog")],
  "dialog-close": [part("dialog", "DialogClose")],
  "dialog-title": [part("dialog", "DialogTitle")],
  // Sheet is shadcn's side panel, built on the dialog primitive.
  drawer: [part("drawer", "Drawer"), part("sheet", "Sheet")],
  field: [part("field", "Field"), part("form", "FormItem")],
  "field-error": [part("field", "FieldError"), part("form", "FormMessage")],
  "field-label": [part("field", "FieldLabel"), part("form", "FormLabel")],
  input: [part("input", "Input")],
  menu: [
    part("dropdown-menu", "DropdownMenu"),
    part("context-menu", "ContextMenu"),
  ],
  "menu-item": [
    part("dropdown-menu", "DropdownMenuItem"),
    part("context-menu", "ContextMenuItem"),
  ],
  "navigation-menu": [part("navigation-menu", "NavigationMenu")],
  select: [part("select", "Select")],
  "select-item": [part("select", "SelectItem")],
  slider: [part("slider", "Slider")],
  switch: [part("switch", "Switch")],
  tabs: [part("tabs", "Tabs")],
  textarea: [part("textarea", "Textarea")],
  // Sonner's Toaster is the current region; `toaster` is the legacy Radix
  // toast wrapper that renders `ToastViewport`.
  "toast-region": [part("sonner", "Toaster"), part("toaster", "Toaster")],
  tooltip: [part("tooltip", "Tooltip")],
};

const shadcnLibrary: ComponentLibrary = {
  id: "shadcn",
  isModuleSourceFile: isShadcnUiSourceFile,
  matchesModule: (specifier, module, context = {}) =>
    isShadcnUiModule(specifier, context.uiAlias, module),
  modulePartNames: () => null,
  name: "shadcn/ui",
  resolveModule: resolveShadcnUiModule,
  roles: SHADCN_ROLES,
};

export {
  isShadcnUiModule,
  isShadcnUiSourceFile,
  resolveShadcnUiModule,
  shadcnLibrary,
};
