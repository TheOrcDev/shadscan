import {
  isArrowFunction,
  isCallExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isJsxElement,
  isMethodDeclaration,
  isPropertyAccessExpression,
  type JsxElement,
  type Node,
} from "typescript";
import { getJsxTagName } from "../ast";
import {
  getUiSdkNamedControls,
  type UiSdkNamedControl,
  type UiSdkNamingKind,
} from "./control-names";
import { readAttributeText, readJsxChildren } from "./jsx-text";
import { UI_SDK_MANIFEST_OVERLAY } from "./manifest-overlay";
import { getNodePosition } from "./project-index/syntax";
import type { UiSdkIndex, UiSdkPartInstance } from "./project-index/types";

const WORD_PATTERN = /[\p{L}\p{N}]+/gu;
const DIACRITIC_PATTERN = /\p{Diacritic}/gu;
const ROW_METHODS = new Set(["flatMap", "map"]);
/** Overlay parts and the trigger that opens them. */
const OVERLAY_TRIGGERS: Readonly<Record<string, string>> = {
  AlertDialogContent: "AlertDialogTrigger",
  DialogContent: "DialogTrigger",
  DrawerContent: "DrawerTrigger",
  MenuContent: "MenuTrigger",
  PopoverContent: "PopoverTrigger",
};
/**
 * Controls a step acts on by name. Containers (dialog content, a tab list, a
 * group root) are named for \`within\` and snapshots; comparing their titles
 * with the buttons inside them would flag every "Delete project?" dialog.
 */
const COMPARED_KINDS: ReadonlySet<UiSdkNamingKind> = new Set([
  "field",
  "item",
  "text",
]);
const ENTRY_OWNED = new Set(
  UI_SDK_MANIFEST_OVERLAY.entryOwnedParts.map(
    ({ entry, part }) => `${entry}#${part}`
  )
);

/** A control with a static name, ready to compare. */
interface NamedCandidate {
  /** The nearest labelled region around it (a legend, a group's label). */
  readonly context: string | null;
  readonly control: UiSdkNamedControl;
  /** Whether it renders once per row of a `.map`. */
  readonly inRows: boolean;
  readonly name: string;
  /** Controls are compared within one component, items within one list. */
  readonly scope: string;
  readonly words: ReadonlySet<string>;
}

/**
 * Two controls whose names collide: one name holds every word of the other.
 * `rows` and `sections` collisions are likely told apart by row text or by
 * their labelled region, so they're advisories.
 */
interface LabelCollision {
  readonly first: NamedCandidate;
  readonly kind: "rows" | "same" | "sections";
  readonly second: NamedCandidate;
}

/** [agent-ready §1] Lowercased, accents stripped, split into words. */
const toWords = (name: string): Set<string> =>
  new Set(
    name
      .normalize("NFD")
      .replace(DIACRITIC_PATTERN, "")
      .toLowerCase()
      .match(WORD_PATTERN) ?? []
  );

const isSubset = (
  small: ReadonlySet<string>,
  large: ReadonlySet<string>
): boolean => [...small].every((word) => large.has(word));

const isFunctionNode = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

/** The outermost function around a node: the component that renders it. */
const getOwner = (node: Node): Node | null => {
  let owner: Node | null = null;

  for (let current = node.parent; current; current = current.parent) {
    if (isFunctionNode(current)) {
      owner = current;
    }
  }

  return owner;
};

/** Whether a node sits in a callback passed to `.map` or `.flatMap`. */
const isInRows = (node: Node): boolean => {
  for (let current = node.parent; current; current = current.parent) {
    const call = current.parent;

    if (
      isFunctionNode(current) &&
      call &&
      isCallExpression(call) &&
      isPropertyAccessExpression(call.expression) &&
      ROW_METHODS.has(call.expression.name.text)
    ) {
      return true;
    }
  }

  return false;
};

const readLegend = (element: JsxElement): string | null => {
  for (const child of element.children) {
    if (!isJsxElement(child)) {
      continue;
    }

    const tagName = getJsxTagName(child.openingElement);
    const text = readJsxChildren(child.children);

    if (
      (tagName === "legend" || tagName?.endsWith("Legend")) &&
      text.kind === "static"
    ) {
      return text.value;
    }
  }

  return null;
};

/**
 * The name of the nearest labelled region around a control: an element
 * with a static `aria-label`, or a fieldset with a legend.
 */
const getContextLabel = (instance: UiSdkPartInstance): string | null => {
  for (
    let current = instance.ast.element.parent;
    current && !isFunctionNode(current);
    current = current.parent
  ) {
    if (!isJsxElement(current)) {
      continue;
    }

    const label = readAttributeText(current.openingElement, "aria-label");

    if (label.kind === "static") {
      return label.value;
    }

    const legend = readLegend(current);

    if (legend) {
      return legend;
    }
  }

  return null;
};

const getScope = (control: UiSdkNamedControl): string => {
  const { instance } = control;

  if (control.kind === "item") {
    const list = instance.ancestors.findLast(
      (ancestor) => ancestor.entry === instance.entry
    );
    return `${instance.file}#list:${list?.id ?? instance.id}`;
  }

  const owner = getOwner(instance.ast.element);
  const position = owner
    ? getNodePosition(instance.ast.element.getSourceFile(), owner)
    : null;

  return `${instance.file}#${position ? `${position.line}:${position.column}` : "module"}`;
};

const toCandidate = (control: UiSdkNamedControl): NamedCandidate | null => {
  const { instance, name } = control;

  if (
    !COMPARED_KINDS.has(control.kind) ||
    name.kind !== "named" ||
    name.text.kind !== "static" ||
    ENTRY_OWNED.has(`${instance.entry}#${instance.part}`)
  ) {
    return null;
  }

  const words = toWords(name.text.value);

  return words.size > 0
    ? {
        context: getContextLabel(instance),
        control,
        inRows: isInRows(instance.ast.element),
        name: name.text.value,
        scope: getScope(control),
        words,
      }
    : null;
};

/**
 * Whether one opens the other's overlay: a "Delete" trigger and a "Delete
 * forever" button inside its dialog. AR11 checks that press-text overlap.
 */
const isTriggerOfOverlay = (
  trigger: UiSdkPartInstance,
  inner: UiSdkPartInstance
): boolean =>
  inner.ancestors.some((content, position) => {
    if (
      content.entry !== trigger.entry ||
      OVERLAY_TRIGGERS[content.part] !== trigger.part
    ) {
      return false;
    }

    // The overlay's root (`AlertDialog`) is the next part of its entry out.
    const root = inner.ancestors
      .slice(position + 1)
      .find((candidate) => candidate.entry === content.entry);

    return (
      root !== undefined &&
      trigger.ancestors.some((candidate) => candidate.id === root.id)
    );
  });

const getOverlayContent = (instance: UiSdkPartInstance): string | null =>
  instance.ancestors.find((ancestor) => ancestor.part in OVERLAY_TRIGGERS)
    ?.id ?? null;

const contains = (outer: UiSdkPartInstance, inner: UiSdkPartInstance) =>
  inner.ancestors.some((ancestor) => ancestor.id === outer.id);

/**
 * Pairs that are never on the page together, or that are one composite:
 * - each sits in a different overlay's content (two popovers' "Cancel");
 * - one holds the other (a `ColorPicker` "Background" and its own
 *   `PopoverTrigger`);
 * - one opens the overlay the other sits in.
 */
const areApart = (a: UiSdkPartInstance, b: UiSdkPartInstance): boolean => {
  const aOverlay = getOverlayContent(a);
  const bOverlay = getOverlayContent(b);

  return (
    (aOverlay !== null && bOverlay !== null && aOverlay !== bOverlay) ||
    contains(a, b) ||
    contains(b, a) ||
    isTriggerOfOverlay(a, b) ||
    isTriggerOfOverlay(b, a)
  );
};

const getCollisionKind = (
  first: NamedCandidate,
  second: NamedCandidate
): LabelCollision["kind"] | null => {
  const collide =
    isSubset(first.words, second.words) || isSubset(second.words, first.words);
  const a = first.control.instance;
  const b = second.control.instance;

  if (!collide || areApart(a, b)) {
    return null;
  }

  if (first.inRows || second.inRows) {
    return "rows";
  }

  return first.context && second.context && first.context !== second.context
    ? "sections"
    : "same";
};

const collectCandidates = (index: UiSdkIndex): NamedCandidate[] =>
  getUiSdkNamedControls(index).flatMap((control) => toCandidate(control) ?? []);

/**
 * Every pair of UI SDK controls rendered together whose names collide, plus
 * each control rendered once per row with the same static name. Also
 * returns how many static names were compared.
 */
const findLabelCollisions = (
  index: UiSdkIndex
): { collisions: LabelCollision[]; compared: number } => {
  const candidates = collectCandidates(index);
  const collisions: LabelCollision[] = [];

  for (const [position, first] of candidates.entries()) {
    if (first.inRows) {
      collisions.push({ first, kind: "rows", second: first });
    }

    for (const second of candidates.slice(position + 1)) {
      const kind =
        first.scope === second.scope ? getCollisionKind(first, second) : null;

      if (kind) {
        collisions.push({ first, kind, second });
      }
    }
  }

  return { collisions, compared: candidates.length };
};

export type { LabelCollision, NamedCandidate };
export { findLabelCollisions, toWords };
