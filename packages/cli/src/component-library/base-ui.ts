import type { ComponentLibrary, LibraryPart, RoleTable } from "./types";

/**
 * Base UI (`@base-ui/react`), imported per entry. Most entries export one
 * namespace object whose members are the parts
 * (`import { Dialog } from "@base-ui/react/dialog"`, then `<Dialog.Title>`);
 * `button` and `input` export a single component.
 *
 * Entries and part names were checked against `@base-ui/react@1.9.0`
 * (`package.json` `exports` and each entry's `index.parts.d.ts`). Base UI
 * isn't a dependency of the CLI, so review this list by hand when a release
 * adds or renames a component.
 */

const BASE_UI_PACKAGE = "@base-ui/react";

/**
 * Component entries only. Utilities (`merge-props`, `use-render`, `types`,
 * `unstable-use-media-query`), context providers (`csp-provider`,
 * `direction-provider`), `internals/*` and the root barrel aren't component
 * modules.
 */
const BASE_UI_COMPONENT_ENTRIES: ReadonlySet<string> = new Set(
  [
    "accordion",
    "alert-dialog",
    "autocomplete",
    "avatar",
    "button",
    "checkbox",
    "checkbox-group",
    "collapsible",
    "combobox",
    "context-menu",
    "dialog",
    "drawer",
    "field",
    "fieldset",
    "form",
    "input",
    "menu",
    "menubar",
    "meter",
    "navigation-menu",
    "number-field",
    "otp-field",
    "popover",
    "preview-card",
    "progress",
    "radio",
    "radio-group",
    "scroll-area",
    "select",
    "separator",
    "slider",
    "switch",
    "tabs",
    "toast",
    "toggle",
    "toggle-group",
    "toolbar",
    "tooltip",
  ].map((entry) => `${BASE_UI_PACKAGE}/${entry}`)
);

const resolveBaseUiModule = (specifier: string): string | null =>
  BASE_UI_COMPONENT_ENTRIES.has(specifier) ? specifier : null;

const part = (entry: string, name: string): LibraryPart => ({
  module: `${BASE_UI_PACKAGE}/${entry}`,
  name,
});

/**
 * Roots are the `Root` member. Base UI has no command palette and no
 * textarea component (a textarea is `Field.Control` rendering a
 * `<textarea>`), so those roles are `null`.
 */
const BASE_UI_ROLES: RoleTable = {
  accordion: [part("accordion", "Accordion.Root")],
  "alert-dialog": [part("alert-dialog", "AlertDialog.Root")],
  button: [part("button", "Button")],
  checkbox: [part("checkbox", "Checkbox.Root")],
  combobox: [part("combobox", "Combobox.Root")],
  command: null,
  dialog: [part("dialog", "Dialog.Root")],
  "dialog-close": [part("dialog", "Dialog.Close")],
  "dialog-title": [part("dialog", "Dialog.Title")],
  drawer: [part("drawer", "Drawer.Root")],
  field: [part("field", "Field.Root")],
  "field-error": [part("field", "Field.Error")],
  "field-label": [part("field", "Field.Label")],
  input: [part("input", "Input")],
  menu: [part("menu", "Menu.Root"), part("context-menu", "ContextMenu.Root")],
  "menu-item": [
    part("menu", "Menu.Item"),
    part("context-menu", "ContextMenu.Item"),
  ],
  "navigation-menu": [part("navigation-menu", "NavigationMenu.Root")],
  select: [part("select", "Select.Root")],
  "select-item": [part("select", "Select.Item")],
  slider: [part("slider", "Slider.Root")],
  switch: [part("switch", "Switch.Root")],
  tabs: [part("tabs", "Tabs.Root")],
  textarea: null,
  "toast-region": [part("toast", "Toast.Viewport")],
  tooltip: [part("tooltip", "Tooltip.Root")],
};

const baseUiLibrary: ComponentLibrary = {
  id: "base-ui",
  isModuleSourceFile: () => false,
  matchesModule: (specifier, module) =>
    resolveBaseUiModule(specifier) === module,
  modulePartNames: () => null,
  name: "Base UI",
  resolveModule: resolveBaseUiModule,
  roles: BASE_UI_ROLES,
};

export { BASE_UI_COMPONENT_ENTRIES, baseUiLibrary, resolveBaseUiModule };
