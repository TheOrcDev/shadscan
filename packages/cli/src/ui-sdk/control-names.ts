import {
  isJsxSelfClosingElement,
  type JsxOpeningLikeElement,
  type Node,
} from "typescript";
import {
  isNamedText,
  type JsxTextValue,
  readAttributeText,
  readElementText,
} from "./jsx-text";
import { UI_SDK_MANIFEST_OVERLAY } from "./manifest-overlay";
import {
  getOpaqueChild,
  getOpening,
  getPointingLabel,
  getRenderElement,
  getRenderHost,
  getSpreadBoundary,
  getWrappingNativeLabel,
  isHiddenFromAgents,
  isRenderElement,
} from "./name-sources";
import type {
  UiSdkIndex,
  UiSdkLocation,
  UiSdkPartInstance,
  UiSdkPartRef,
} from "./project-index/types";
import { getCreatePartsRootRole, type RootRole } from "./root-roles";

const FIELD = "@ui-sdk/react/field";
const LABEL = "@ui-sdk/react/label";
const TABS = "@ui-sdk/react/tabs";
const RADIO = "@ui-sdk/react/radio";
const NAME_KEYS = ["aria-label", "aria-labelledby"];
const TEXT_KEYS = [...NAME_KEYS, "children"];
const ITEM_KEYS = ["children", "label"];
const FIELD_KEYS = [...NAME_KEYS, "id"];

/**
 * How a control gets its name, which decides where the rule looks.
 * - `text`: visible text or `aria-label` (buttons, triggers, toggles).
 * - `item`: visible text only (items and tabs).
 * - `field`: a `FieldLabel`, label part, `Label` or `aria-label`.
 * - `content`: the title part inside it, or `aria-label` (dialog content).
 * - `list`: `aria-label` only (a tab list).
 * - `group`: a `createParts` root whose role doesn't take its name from its
 *   content.
 */
type UiSdkNamingKind = "content" | "field" | "group" | "item" | "list" | "text";

type UiSdkNameSource =
  | "aria-label"
  | "aria-labelledby"
  | "control-part"
  | "field-label"
  | "label"
  | "label-part"
  | "text";

type UiSdkControlName =
  | { readonly kind: "boundary"; readonly message: string }
  | {
      readonly kind: "named";
      readonly source: UiSdkNameSource;
      /** Static or dynamic text; `aria-labelledby` is dynamic. */
      readonly text: JsxTextValue;
    }
  | {
      readonly kind: "unnamed";
      readonly message: string;
      readonly remediation: string;
    };

interface UiSdkNamedControl {
  /** Where the primitive's root slot is defined, for a `createParts` root. */
  readonly definition: UiSdkLocation | null;
  readonly instance: UiSdkPartInstance;
  readonly kind: UiSdkNamingKind;
  readonly name: UiSdkControlName;
}

const DYNAMIC: JsxTextValue = { kind: "dynamic" };
/** `AutocompleteItemText`, `SelectItemText`: written childless, they show the item's label. */
const DATA_TEXT_PART_PATTERN = /ItemText$/;

const toKey = ({ entry, part }: { entry: string | null; part: string }) =>
  `${entry ?? ""}#${part}`;

const keySet = (refs: readonly { entry: string; part: string }[]) =>
  new Set(refs.map(toKey));

const ITEM_PARTS = keySet(UI_SDK_MANIFEST_OVERLAY.itemParts);
const TEXT_NAMED_PARTS = keySet(UI_SDK_MANIFEST_OVERLAY.textNamedParts);
const SELF_LABELLED_PARTS = keySet(UI_SDK_MANIFEST_OVERLAY.selfLabelledParts);
const FIELD_LABELLED_PARTS = keySet(UI_SDK_MANIFEST_OVERLAY.fieldLabelledParts);
const CONTENT_PARTS = new Set(
  [
    { entry: "@ui-sdk/react/alert-dialog", part: "AlertDialogContent" },
    { entry: "@ui-sdk/react/dialog", part: "DialogContent" },
    { entry: "@ui-sdk/react/drawer", part: "DrawerContent" },
  ].map(toKey)
);
const LIST_PARTS = new Set([toKey({ entry: TABS, part: "TabsList" })]);

const is = (ref: UiSdkPartRef, entry: string, part: string): boolean =>
  ref.entry === entry && ref.part === part;

/** Label parts that name `ref` from inside it (`DialogTitle`, `SelectLabel`). */
const getLabelPartKeys = (ref: UiSdkPartRef): Set<string> =>
  new Set(
    UI_SDK_MANIFEST_OVERLAY.labelParts
      .filter((label) => label.entry === ref.entry && label.names === ref.part)
      .map(toKey)
  );

const getControlPartKeys = (ref: UiSdkPartRef): Set<string> =>
  new Set(
    UI_SDK_MANIFEST_OVERLAY.controlParts
      .filter((label) => label.entry === ref.entry && label.names === ref.part)
      .map(toKey)
  );

interface NamingContext {
  readonly descendants: ReadonlyMap<string, readonly UiSdkPartInstance[]>;
  readonly index: UiSdkIndex;
  readonly partElements: ReadonlySet<Node>;
  readonly textElements: ReadonlySet<Node>;
}

const getDescendants = (
  context: NamingContext,
  instance: UiSdkPartInstance
): readonly UiSdkPartInstance[] => context.descendants.get(instance.id) ?? [];

const named = (
  source: UiSdkNameSource,
  text: JsxTextValue
): UiSdkControlName => ({
  kind: "named",
  source,
  text,
});

const tag = (instance: UiSdkPartInstance): string =>
  `\`<${instance.tagName}>\``;

/** `aria-label` or `aria-labelledby` on an element, or `null`. */
const readAriaName = (
  opening: JsxOpeningLikeElement
): UiSdkControlName | null => {
  const label = readAttributeText(opening, "aria-label");

  if (isNamedText(label)) {
    return named("aria-label", label);
  }

  return isNamedText(readAttributeText(opening, "aria-labelledby"))
    ? named("aria-labelledby", DYNAMIC)
    : null;
};

const describeRenderFunction = (instance: UiSdkPartInstance): string | null =>
  instance.render.kind === "function"
    ? `${tag(instance)} renders through a \`render\` function, so its name can't be read statically.`
    : null;

/** A text value that can't be read: a function of state, or a component. */
const describeOpaqueText = (
  instance: UiSdkPartInstance,
  text: JsxTextValue
): string | null => {
  if (text.kind === "function" || instance.childrenFunction) {
    return `The children of ${tag(instance)} are a function of state, so its text can't be read statically.`;
  }

  const renderFunction = describeRenderFunction(instance);

  if (renderFunction) {
    return renderFunction;
  }

  return text.kind === "component"
    ? `${tag(instance)} shows only \`<${text.tagName}>\`, a component whose text can't be read statically.`
    : null;
};

/** Visible text: the children, then the `render` element's own text. */
const readVisibleText = (
  context: NamingContext,
  instance: UiSdkPartInstance
): JsxTextValue => {
  const options = { textElements: context.textElements };
  const own = readElementText(instance.ast.element, options);
  const renderElement = getRenderElement(instance);

  if (isNamedText(own) || !renderElement) {
    return own;
  }

  const rendered = readElementText(renderElement, options);
  return isNamedText(rendered) ? rendered : own;
};

const nameByText = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName => {
  const renderElement = getRenderElement(instance);
  const aria =
    readAriaName(instance.ast.opening) ??
    (renderElement ? readAriaName(getOpening(renderElement)) : null);

  if (aria) {
    return aria;
  }

  const text = readVisibleText(context, instance);

  if (isNamedText(text)) {
    return named("text", text);
  }

  if (
    SELF_LABELLED_PARTS.has(toKey(instance)) &&
    isJsxSelfClosingElement(instance.ast.element)
  ) {
    return named("text", DYNAMIC);
  }

  const boundary =
    describeOpaqueText(instance, text) ??
    getSpreadBoundary(instance, TEXT_KEYS, context.index.boundaries);

  return boundary
    ? { kind: "boundary", message: boundary }
    : {
        kind: "unnamed",
        message: `${tag(instance)} has no accessible name: it shows no text and has no \`aria-label\`.`,
        remediation: `Give ${tag(instance)} visible text, or an \`aria-label\` when it shows only an icon.`,
      };
};

const nameItem = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName => {
  const text = readVisibleText(context, instance);

  if (isNamedText(text)) {
    return named("text", text);
  }

  const label = readAttributeText(instance.ast.opening, "label");

  if (isNamedText(label)) {
    return named("label", label);
  }

  const boundary =
    describeOpaqueText(instance, text) ??
    getSpreadBoundary(instance, ITEM_KEYS, context.index.boundaries);

  if (boundary) {
    return { kind: "boundary", message: boundary };
  }

  const remediation = `Put the item's name in the text of ${tag(instance)} (visually hidden if it shows only an icon).`;

  return readAriaName(instance.ast.opening)
    ? {
        kind: "unnamed",
        message: `${tag(instance)} is named only by \`aria-label\`, and \`aria-label\` on an item is ignored: items are named by their visible text.`,
        remediation,
      }
    : {
        kind: "unnamed",
        message: `${tag(instance)} has no visible text, and items are named only by their text.`,
        remediation,
      };
};

const findNearestAncestor = (
  instance: UiSdkPartInstance,
  entry: string,
  part: string
) => instance.ancestors.find((ancestor) => is(ancestor, entry, part)) ?? null;

/** A `FieldLabel` (or a group's `FieldLegend`) in the control's own field. */
const nameFromField = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName | null => {
  const scopes: [string, string][] = [["Field", "FieldLabel"]];

  if (is(instance, RADIO, "RadioGroup")) {
    scopes.push(["FieldSet", "FieldLegend"]);
  }

  for (const [scopePart, labelPart] of scopes) {
    const scope = findNearestAncestor(instance, FIELD, scopePart);
    const scopeInstance = scope
      ? context.index.partInstances.find(
          (candidate) => candidate.id === scope.id
        )
      : null;
    const label = scopeInstance
      ? getDescendants(context, scopeInstance).find(
          (candidate) =>
            is(candidate, FIELD, labelPart) &&
            findNearestAncestor(candidate, FIELD, scopePart)?.id === scope?.id
        )
      : null;

    if (label) {
      const text = readElementText(label.ast.element);
      return named("field-label", isNamedText(text) ? text : DYNAMIC);
    }
  }

  return null;
};

/** A `Label` part or native `<label>` around the control, or pointing at it. */
const nameFromLabel = (
  instance: UiSdkPartInstance
): UiSdkControlName | null => {
  const labelPart = findNearestAncestor(instance, LABEL, "Label");
  const wrapping =
    getWrappingNativeLabel(instance.ast.element) ??
    (labelPart ? null : getPointingLabel(instance));

  if (labelPart || wrapping) {
    const text = wrapping
      ? readElementText(wrapping, { skip: instance.ast.element })
      : DYNAMIC;
    return named("label", isNamedText(text) ? text : DYNAMIC);
  }

  return null;
};

/** A label part inside the control (`SelectLabel`), or a named inner part. */
const nameFromInnerParts = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName | null => {
  const descendants = getDescendants(context, instance);
  const labelKeys = getLabelPartKeys(instance);
  const label = descendants.find((candidate) =>
    labelKeys.has(toKey(candidate))
  );

  if (label) {
    const text = readElementText(label.ast.element);
    return named("label-part", isNamedText(text) ? text : DYNAMIC);
  }

  const controlKeys = getControlPartKeys(instance);

  for (const candidate of descendants.filter((part) =>
    controlKeys.has(toKey(part))
  )) {
    const host = getRenderHost(candidate.ast.element);
    const aria =
      readAriaName(candidate.ast.opening) ?? (host ? readAriaName(host) : null);

    if (aria?.kind === "named") {
      return named("control-part", aria.text);
    }

    // A trigger names its control by its text ("Browse Files").
    const text = candidate.part.endsWith("Trigger")
      ? readVisibleText(context, candidate)
      : null;

    if (text && isNamedText(text)) {
      return named("control-part", text);
    }
  }

  return null;
};

/**
 * A prop that names the control: [docs:rating] "Name a read-only rating with
 * `getValueLabel`, so its name includes the score."
 */
const NAME_PROPS: ReadonlyMap<string, string> = new Map([
  [toKey({ entry: "@ui-sdk/react/rating", part: "Rating" }), "getValueLabel"],
]);

const nameFromProp = (instance: UiSdkPartInstance): UiSdkControlName | null => {
  const prop = NAME_PROPS.get(toKey(instance));

  return prop &&
    instance.attributes.some((attribute) => attribute.name === prop)
    ? named("label", DYNAMIC)
    : null;
};

/**
 * A control driven by a `controller` is named where the controller's other
 * parts sit: [docs:select] "A trigger outside the select also takes
 * `controller`", so a `FieldLabel` around that trigger names it.
 */
const nameFromController = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName | null => {
  const controller = instance.attributes.find(
    (attribute) => attribute.name === "controller"
  );

  if (!controller) {
    return null;
  }

  const expression = controller.ast.attribute.initializer?.getText();

  for (const candidate of context.index.partInstances) {
    const shared =
      candidate !== instance &&
      candidate.file === instance.file &&
      candidate.entry === instance.entry &&
      candidate.attributes.some(
        (attribute) =>
          attribute.name === "controller" &&
          attribute.ast.attribute.initializer?.getText() === expression
      );
    const name = shared
      ? (readAriaName(candidate.ast.opening) ??
        nameFromField(context, candidate) ??
        nameFromLabel(candidate))
      : null;

    if (name) {
      return name;
    }
  }

  return null;
};

const getOpaqueScope = (
  context: NamingContext,
  instance: UiSdkPartInstance,
  scopePart: string
): string | null => {
  const scope = findNearestAncestor(instance, FIELD, scopePart);
  const scopeInstance = scope
    ? context.index.partInstances.find((candidate) => candidate.id === scope.id)
    : null;
  const opaque = scopeInstance
    ? getOpaqueChild(scopeInstance.ast.element, context.partElements)
    : null;

  return opaque
    ? `The \`Field\` around ${tag(instance)} renders ${opaque}, which may hold its \`FieldLabel\`.`
    : null;
};

const nameField = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName => {
  const name =
    readAriaName(instance.ast.opening) ??
    nameFromInnerParts(context, instance) ??
    nameFromField(context, instance) ??
    nameFromLabel(instance) ??
    nameFromProp(instance) ??
    nameFromController(context, instance);

  if (name) {
    return name;
  }

  const boundary =
    describeRenderFunction(instance) ??
    getSpreadBoundary(instance, FIELD_KEYS, context.index.boundaries) ??
    getOpaqueScope(context, instance, "Field");

  return boundary
    ? { kind: "boundary", message: boundary }
    : {
        kind: "unnamed",
        message: `${tag(instance)} has no name: no \`FieldLabel\` in its \`Field\`, no label part or \`Label\`, and no \`aria-label\`.`,
        remediation: `Put ${tag(instance)} in a \`Field\` with a \`FieldLabel\`, or give it an \`aria-label\`.`,
      };
};

const nameContent = (
  context: NamingContext,
  instance: UiSdkPartInstance
): UiSdkControlName => {
  const name =
    readAriaName(instance.ast.opening) ?? nameFromInnerParts(context, instance);

  if (name) {
    return name;
  }

  const opaque = getOpaqueChild(instance.ast.element, context.partElements);
  const boundary =
    getSpreadBoundary(instance, NAME_KEYS, context.index.boundaries) ??
    (opaque
      ? `${tag(instance)} renders ${opaque}, which may hold its title.`
      : null);
  const title = instance.part.replace("Content", "Title");

  return boundary
    ? { kind: "boundary", message: boundary }
    : {
        kind: "unnamed",
        message: `${tag(instance)} has no \`${title}\` and no \`aria-label\`, so it has no name.`,
        remediation: `Add a \`<${title}>\` inside ${tag(instance)}, or give it an \`aria-label\`.`,
      };
};

const nameByAriaOnly = (
  context: NamingContext,
  instance: UiSdkPartInstance,
  unnamed: { message: string; remediation: string }
): UiSdkControlName => {
  const name = readAriaName(instance.ast.opening) ?? nameFromLabel(instance);

  if (name) {
    return name;
  }

  const boundary = getSpreadBoundary(
    instance,
    FIELD_KEYS,
    context.index.boundaries
  );

  return boundary
    ? { kind: "boundary", message: boundary }
    : { kind: "unnamed", ...unnamed };
};

const nameGroupRoot = (
  context: NamingContext,
  instance: UiSdkPartInstance,
  role: string
): UiSdkControlName =>
  nameByAriaOnly(context, instance, {
    message: `${tag(instance)} has role "${role}" and no \`aria-label\`: a group doesn't take its name from the text inside it.`,
    remediation: `Give ${tag(instance)} an \`aria-label\`, or point a \`Label\` at it.`,
  });

const getKind = (
  instance: UiSdkPartInstance,
  rootRole: RootRole | null
): UiSdkNamingKind | null => {
  const key = toKey(instance);

  if (ITEM_PARTS.has(key)) {
    return "item";
  }

  if (TEXT_NAMED_PARTS.has(key)) {
    return "text";
  }

  if (FIELD_LABELLED_PARTS.has(key)) {
    return "field";
  }

  if (CONTENT_PARTS.has(key)) {
    return "content";
  }

  if (LIST_PARTS.has(key)) {
    return "list";
  }

  if (rootRole?.kind === "group" || rootRole?.kind === "boundary") {
    return "group";
  }

  return rootRole?.kind === "content" ? "text" : null;
};

const nameControl = (
  context: NamingContext,
  instance: UiSdkPartInstance,
  kind: UiSdkNamingKind,
  rootRole: RootRole | null
): UiSdkControlName => {
  switch (kind) {
    case "item":
      return nameItem(context, instance);
    case "text":
      return nameByText(context, instance);
    case "field":
      return nameField(context, instance);
    case "content":
      return nameContent(context, instance);
    case "list":
      return nameByAriaOnly(context, instance, {
        message: `${tag(instance)} has no \`aria-label\`, so its tabs have no name.`,
        remediation: `Give ${tag(instance)} an \`aria-label\` that says what the tabs switch, like \`aria-label="Settings"\`.`,
      });
    default:
      return nameGroupRoot(
        context,
        instance,
        rootRole?.kind === "group" ? rootRole.role : "group"
      );
  }
};

const createContext = (index: UiSdkIndex): NamingContext => {
  const descendants = new Map<string, UiSdkPartInstance[]>();

  for (const instance of index.partInstances) {
    for (const ancestor of instance.ancestors) {
      const list = descendants.get(ancestor.id) ?? [];
      list.push(instance);
      descendants.set(ancestor.id, list);
    }
  }

  return {
    descendants,
    index,
    partElements: new Set(
      index.partInstances.map((instance) => instance.ast.element)
    ),
    textElements: new Set(
      index.partInstances
        .filter(
          (instance) =>
            DATA_TEXT_PART_PATTERN.test(instance.part) &&
            isJsxSelfClosingElement(instance.ast.element)
        )
        .map((instance) => instance.ast.element)
    ),
  };
};

const cache = new WeakMap<UiSdkIndex, readonly UiSdkNamedControl[]>();

/**
 * Every rendered UI SDK control that needs a name, with the name it gets or
 * why it has none. Controls hidden from agents (`data-agent-hidden`,
 * `aria-hidden`) are left out. Shared by the naming rules.
 */
const getUiSdkNamedControls = (
  index: UiSdkIndex
): readonly UiSdkNamedControl[] => {
  const cached = cache.get(index);

  if (cached) {
    return cached;
  }

  const context = createContext(index);
  const controls: UiSdkNamedControl[] = [];

  for (const instance of index.partInstances) {
    if (isHiddenFromAgents(instance) || isRenderElement(instance)) {
      continue;
    }

    const rootRole = getCreatePartsRootRole(index, instance);
    const kind = getKind(instance, rootRole);

    if (kind === null) {
      continue;
    }

    controls.push({
      definition: rootRole?.definition ?? null,
      instance,
      kind,
      name:
        rootRole?.kind === "boundary"
          ? { kind: "boundary", message: rootRole.message }
          : nameControl(context, instance, kind, rootRole),
    });
  }

  cache.set(index, controls);
  return controls;
};

export type {
  UiSdkControlName,
  UiSdkNamedControl,
  UiSdkNameSource,
  UiSdkNamingKind,
};
export { getUiSdkNamedControls };
