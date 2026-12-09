import {
  getUiSdkComponent,
  getUiSdkComponentEntries,
} from "../ui-sdk/manifest";
import type { ComponentLibrary, LibraryPart, RoleTable } from "./types";

/**
 * UI SDK (`@ui-sdk/react`), imported per entry
 * (`import { DialogTitle } from "@ui-sdk/react/dialog"`). Valid entries and
 * their parts come from the generated manifest, so only the 55 component
 * entries match: `@ui-sdk/react/primitive`, `@ui-sdk/react/agent` and the
 * other non-component entries don't, and neither does `@ui-sdk/core`.
 *
 * Project parts built with `createParts` live in local modules. They reach
 * the matcher through a `LocalPartModuleResolver` from the I4 project index,
 * not through this adapter.
 */

let componentEntries: ReadonlySet<string> | undefined;

const getComponentEntries = (): ReadonlySet<string> => {
  componentEntries ??= new Set(getUiSdkComponentEntries());
  return componentEntries;
};

const resolveUiSdkModule = (specifier: string): string | null =>
  getComponentEntries().has(specifier) ? specifier : null;

const part = (entry: string, name: string): LibraryPart => ({
  module: `@ui-sdk/react/${entry}`,
  name,
});

/**
 * Every part here is checked against the manifest in
 * `test/component-library.test.ts`, by entry, so a manifest bump that
 * renames one fails loudly. `@ui-sdk/react/menubar` exports only `Menubar`;
 * its menus and items are the `menu` entry's parts, which the `menu` and
 * `menu-item` roles already name.
 */
const UI_SDK_ROLES: RoleTable = {
  accordion: [part("accordion", "Accordion")],
  "alert-dialog": [part("alert-dialog", "AlertDialog")],
  button: [part("button", "Button")],
  checkbox: [part("checkbox", "Checkbox")],
  combobox: [part("combobox", "Combobox")],
  command: [part("command", "Command")],
  dialog: [part("dialog", "Dialog")],
  "dialog-close": [part("dialog", "DialogClose")],
  "dialog-title": [part("dialog", "DialogTitle")],
  drawer: [part("drawer", "Drawer")],
  field: [part("field", "Field")],
  "field-error": [part("field", "FieldError")],
  "field-label": [part("field", "FieldLabel")],
  input: [part("input", "Input")],
  menu: [part("menu", "Menu")],
  "menu-item": [part("menu", "MenuItem")],
  "navigation-menu": [part("navigation-menu", "NavigationMenu")],
  select: [part("select", "Select")],
  "select-item": [part("select", "SelectItem")],
  slider: [part("slider", "Slider")],
  switch: [part("switch", "Switch")],
  tabs: [part("tabs", "Tabs")],
  textarea: [part("textarea", "Textarea")],
  "toast-region": [part("toast", "ToastRegion")],
  tooltip: [part("tooltip", "Tooltip")],
};

const uiSdkLibrary: ComponentLibrary = {
  id: "ui-sdk",
  isModuleSourceFile: () => false,
  matchesModule: (specifier, module) =>
    resolveUiSdkModule(specifier) === module,
  modulePartNames: (module) =>
    resolveUiSdkModule(module) === null
      ? null
      : (getUiSdkComponent(module)?.parts ?? null),
  name: "UI SDK",
  resolveModule: resolveUiSdkModule,
  roles: UI_SDK_ROLES,
};

export { resolveUiSdkModule, uiSdkLibrary };
