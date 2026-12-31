/**
 * Hand-curated UI SDK facts that the generated manifest's Composition trees
 * don't say. Every part named here is checked against the manifest in
 * `test/ui-sdk-manifest.test.ts`, so a version bump that renames or drops a
 * part fails loudly instead of silently weakening a rule. Review the whole
 * overlay with each bump, then update `verifiedVersion`.
 *
 * Sources are the docs shipped in `@ui-sdk/react` (`docs/components/*.md`,
 * `docs/agents.md`) and the skill's `references/agent-ready.md` in
 * `@ui-sdk/core`.
 */

interface UiSdkPartRef {
  readonly entry: string;
  readonly part: string;
}

/** A part that names another part of its entry from inside that part. */
interface UiSdkLabelPart extends UiSdkPartRef {
  readonly names: string;
}

/** A Close part whose `value` is the agreeing answer of a confirm dialog. */
interface UiSdkConfirmPart extends UiSdkPartRef {
  readonly content: string;
  readonly trigger: string;
  readonly value: string;
}

const ALERT_DIALOG = "@ui-sdk/react/alert-dialog";
const AUTOCOMPLETE = "@ui-sdk/react/autocomplete";
const BUTTON = "@ui-sdk/react/button";
const CHECKBOX = "@ui-sdk/react/checkbox";
const COLLAPSIBLE = "@ui-sdk/react/collapsible";
const COLOR_PICKER = "@ui-sdk/react/color-picker";
const COMBOBOX = "@ui-sdk/react/combobox";
const COMMAND = "@ui-sdk/react/command";
const DATE_INPUT = "@ui-sdk/react/date-input";
const DATE_PICKER = "@ui-sdk/react/date-picker";
const DIALOG = "@ui-sdk/react/dialog";
const DRAWER = "@ui-sdk/react/drawer";
const FIELD = "@ui-sdk/react/field";
const FILE_INPUT = "@ui-sdk/react/file-input";
const INPUT = "@ui-sdk/react/input";
const LISTBOX = "@ui-sdk/react/listbox";
const MENU = "@ui-sdk/react/menu";
const METER = "@ui-sdk/react/meter";
const NUMBER_INPUT = "@ui-sdk/react/number-input";
const OTP_INPUT = "@ui-sdk/react/otp-input";
const PASSWORD_INPUT = "@ui-sdk/react/password-input";
const POPOVER = "@ui-sdk/react/popover";
const PROGRESS = "@ui-sdk/react/progress";
const RADIO = "@ui-sdk/react/radio";
const RATING = "@ui-sdk/react/rating";
const SEGMENTED_CONTROL = "@ui-sdk/react/segmented-control";
const SELECT = "@ui-sdk/react/select";
const SLIDER = "@ui-sdk/react/slider";
const SWITCH = "@ui-sdk/react/switch";
const TABS = "@ui-sdk/react/tabs";
const TEXTAREA = "@ui-sdk/react/textarea";
const TIME_INPUT = "@ui-sdk/react/time-input";
const TOAST = "@ui-sdk/react/toast";
const TOGGLE = "@ui-sdk/react/toggle";
const TOKEN_INPUT = "@ui-sdk/react/token-input";
const TOOLBAR = "@ui-sdk/react/toolbar";
const TREE = "@ui-sdk/react/tree";
const TRIGGER_MENU = "@ui-sdk/react/trigger-menu";

/**
 * Label parts, found inside the part they name. [skill] "Use the
 * component's label part (`FieldLabel`, `SelectLabel`, `DialogTitle`)".
 * Each page's API Reference says so: "Names the dialog", "Names its group",
 * "`MeterLabel` gives it a visible name". `FieldLabel` is in
 * `fieldLabelledParts`, since it names a control from the enclosing `Field`.
 */
const labelParts: readonly UiSdkLabelPart[] = [
  {
    entry: ALERT_DIALOG,
    names: "AlertDialogContent",
    part: "AlertDialogTitle",
  },
  { entry: AUTOCOMPLETE, names: "Autocomplete", part: "AutocompleteLabel" },
  {
    entry: AUTOCOMPLETE,
    names: "AutocompleteGroup",
    part: "AutocompleteGroupLabel",
  },
  { entry: COMBOBOX, names: "Combobox", part: "ComboboxLabel" },
  { entry: COMBOBOX, names: "ComboboxGroup", part: "ComboboxGroupLabel" },
  { entry: COMMAND, names: "CommandGroup", part: "CommandGroupLabel" },
  { entry: DIALOG, names: "DialogContent", part: "DialogTitle" },
  { entry: DRAWER, names: "DrawerContent", part: "DrawerTitle" },
  { entry: FIELD, names: "FieldSet", part: "FieldLegend" },
  { entry: LISTBOX, names: "ListboxGroup", part: "ListboxGroupLabel" },
  { entry: MENU, names: "MenuGroup", part: "MenuGroupLabel" },
  { entry: METER, names: "Meter", part: "MeterLabel" },
  { entry: POPOVER, names: "PopoverContent", part: "PopoverTitle" },
  { entry: PROGRESS, names: "Progress", part: "ProgressLabel" },
  { entry: SELECT, names: "Select", part: "SelectLabel" },
  { entry: SELECT, names: "SelectGroup", part: "SelectGroupLabel" },
  { entry: TREE, names: "TreeItem", part: "TreeItemLabel" },
  {
    entry: TRIGGER_MENU,
    names: "TriggerMenuGroup",
    part: "TriggerMenuGroupLabel",
  },
];

/**
 * Controls a `FieldLabel` names from their enclosing `Field` ([docs:field]
 * "The label names the control"), as each page's own examples show. A
 * `Label` from `@ui-sdk/react/label` that wraps or points at one names it too
 * ([docs:label] "it names the control").
 */
const fieldLabelledParts: readonly UiSdkPartRef[] = [
  { entry: AUTOCOMPLETE, part: "Autocomplete" },
  { entry: CHECKBOX, part: "Checkbox" },
  { entry: COLOR_PICKER, part: "ColorPicker" },
  { entry: COMBOBOX, part: "Combobox" },
  { entry: DATE_INPUT, part: "DateInput" },
  { entry: DATE_PICKER, part: "DatePicker" },
  { entry: FILE_INPUT, part: "FileInput" },
  { entry: INPUT, part: "Input" },
  { entry: LISTBOX, part: "Listbox" },
  { entry: NUMBER_INPUT, part: "NumberInput" },
  { entry: OTP_INPUT, part: "OTPInput" },
  { entry: PASSWORD_INPUT, part: "PasswordInput" },
  { entry: RADIO, part: "RadioGroup" },
  { entry: RATING, part: "Rating" },
  { entry: SEGMENTED_CONTROL, part: "SegmentedControl" },
  { entry: SELECT, part: "Select" },
  { entry: SLIDER, part: "Slider" },
  { entry: SWITCH, part: "Switch" },
  { entry: TEXTAREA, part: "Textarea" },
  { entry: TIME_INPUT, part: "TimeInput" },
  { entry: TOKEN_INPUT, part: "TokenInput" },
];

/**
 * Inner parts whose `aria-label` names the control they sit in, for a
 * control used without a `Field`. [docs:slider] "A single thumb is named by
 * a `FieldLabel` in a `Field`, or by `aria-label` on the thumb";
 * [docs:select] "`SelectLabel` names the trigger"; and each page's examples
 * (`<NumberInputControl aria-label="Quantity" />`,
 * `<ComboboxInput aria-label="Fruit" />`,
 * `<DatePickerInput aria-label="Due date" />`).
 */
const controlParts: readonly UiSdkLabelPart[] = [
  { entry: AUTOCOMPLETE, names: "Autocomplete", part: "AutocompleteInput" },
  { entry: COMBOBOX, names: "Combobox", part: "ComboboxInput" },
  { entry: DATE_PICKER, names: "DatePicker", part: "DatePickerInput" },
  // [docs:file-input] "A trigger is enough when you only need the system
  // file picker": its text ("Browse Files") names the control.
  { entry: FILE_INPUT, names: "FileInput", part: "FileInputTrigger" },
  { entry: NUMBER_INPUT, names: "NumberInput", part: "NumberInputControl" },
  {
    entry: PASSWORD_INPUT,
    names: "PasswordInput",
    part: "PasswordInputControl",
  },
  { entry: SELECT, names: "Select", part: "SelectTrigger" },
  { entry: SLIDER, names: "Slider", part: "SliderThumb" },
  // [docs:token-input] "Give it a visible label through a Field, or an
  // `aria-label`" (`<TokenInputEditor aria-label="Prompt" />`).
  { entry: TOKEN_INPUT, names: "TokenInput", part: "TokenInputEditor" },
];

/**
 * Items and tabs, named only by their visible text. [agent-ready §1] "Items
 * and tabs are named by their visible text. `aria-label` on an item is
 * ignored." Accordion sections are left out until burn-in shows whether
 * their trigger's `aria-label` counts.
 */
const itemParts: readonly UiSdkPartRef[] = [
  { entry: AUTOCOMPLETE, part: "AutocompleteItem" },
  { entry: COMBOBOX, part: "ComboboxItem" },
  { entry: COMMAND, part: "CommandItem" },
  { entry: LISTBOX, part: "ListboxItem" },
  { entry: MENU, part: "MenuCheckboxItem" },
  { entry: MENU, part: "MenuItem" },
  { entry: MENU, part: "MenuRadioItem" },
  { entry: SEGMENTED_CONTROL, part: "SegmentedControlItem" },
  { entry: SELECT, part: "SelectItem" },
  { entry: TABS, part: "TabsTab" },
  { entry: TREE, part: "TreeItem" },
  { entry: TRIGGER_MENU, part: "TriggerMenuItem" },
];

/**
 * Buttons named by their visible text, or by `aria-label` when they have
 * none (an icon-only button). [skill] "`aria-label` when there's no visible
 * text"; [docs:toggle] "the text alone names the button".
 */
const textNamedParts: readonly UiSdkPartRef[] = [
  { entry: ALERT_DIALOG, part: "AlertDialogClose" },
  { entry: ALERT_DIALOG, part: "AlertDialogTrigger" },
  { entry: BUTTON, part: "Button" },
  { entry: COLLAPSIBLE, part: "CollapsibleTrigger" },
  { entry: DIALOG, part: "DialogClose" },
  { entry: DIALOG, part: "DialogTrigger" },
  { entry: DRAWER, part: "DrawerClose" },
  { entry: DRAWER, part: "DrawerTrigger" },
  { entry: MENU, part: "MenuTrigger" },
  { entry: POPOVER, part: "PopoverClose" },
  { entry: POPOVER, part: "PopoverTrigger" },
  { entry: TOAST, part: "ToastAction" },
  { entry: TOAST, part: "ToastClose" },
  { entry: TOGGLE, part: "Toggle" },
  { entry: TOOLBAR, part: "ToolbarButton" },
];

/**
 * Parts that show their own text when written without children: a toast's
 * action renders the label passed to the toaster ([docs:toast]
 * `<ToastAction data-variant="solid" />`).
 */
const selfLabelledParts: readonly UiSdkPartRef[] = [
  { entry: TOAST, part: "ToastAction" },
];

/**
 * Parts that belong to their component's entry, so their name needn't be
 * unique on the page. [agent-ready §1] "A part like a password's Show toggle
 * or a number input's step buttons belongs to its component's entry".
 */
const entryOwnedParts: readonly UiSdkPartRef[] = [
  { entry: NUMBER_INPUT, part: "NumberInputDecrement" },
  { entry: NUMBER_INPUT, part: "NumberInputIncrement" },
  { entry: PASSWORD_INPUT, part: "PasswordInputToggle" },
];

/**
 * Components whose value is secret without a mark. [docs:agents] "Password
 * Input and OTP Input stay redacted while their text is shown."
 */
const autoSecretParts: readonly UiSdkPartRef[] = [
  { entry: OTP_INPUT, part: "OTPInput" },
  { entry: PASSWORD_INPUT, part: "PasswordInput" },
];

/**
 * A native control is secret without a mark when its `type` and
 * `autocomplete`, joined by a space, match this. Copied from the bridge's own
 * test in `@ui-sdk/core` (`dist/page/observe/registry.js`, `secretControl`):
 * "Password, card and one-time-code fields are already secret."
 */
const AUTO_SECRET_CONTROL_PATTERN =
  /\b(password|current-password|new-password|one-time-code|cc-[a-z-]+)\b/i;

/**
 * [agent-ready §4] "For a confirm dialog, put it on the button that
 * confirms, `<AlertDialogClose value="confirm">`, not on the trigger … or
 * the content". [docs:alert-dialog] "`value="confirm"` is the agreeing
 * answer that the confirm helper recognizes."
 */
const confirmParts: readonly UiSdkConfirmPart[] = [
  {
    content: "AlertDialogContent",
    entry: ALERT_DIALOG,
    part: "AlertDialogClose",
    trigger: "AlertDialogTrigger",
    value: "confirm",
  },
];

const UI_SDK_MANIFEST_OVERLAY = {
  autoSecretControlPattern: AUTO_SECRET_CONTROL_PATTERN,
  autoSecretParts,
  confirmParts,
  controlParts,
  entryOwnedParts,
  fieldLabelledParts,
  itemParts,
  labelParts,
  selfLabelledParts,
  textNamedParts,
  /** The `@ui-sdk/react` version this overlay was last reviewed against. */
  verifiedVersion: "0.1.0-beta.24",
} as const;

/** Whether a native control's `type` or `autocomplete` makes it secret. */
const isUiSdkAutoSecretControl = ({
  autoComplete,
  type,
}: {
  autoComplete?: string | null;
  type?: string | null;
}): boolean =>
  AUTO_SECRET_CONTROL_PATTERN.test(`${type ?? ""} ${autoComplete ?? ""}`);

export type { UiSdkConfirmPart, UiSdkLabelPart, UiSdkPartRef };
export { isUiSdkAutoSecretControl, UI_SDK_MANIFEST_OVERLAY };
