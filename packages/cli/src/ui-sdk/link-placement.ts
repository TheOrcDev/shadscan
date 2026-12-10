import {
  isJsxElement,
  isJsxOpeningElement,
  type JsxOpeningLikeElement,
  type Node,
} from "typescript";
import { getJsxAttributeValue, getJsxTagName } from "../ast";
import type { UiSdkIndex, UiSdkPartInstance } from "./project-index/types";

/**
 * Where a link sits, for deciding whether agents should be able to follow
 * it. [docs:agents Read the Page] "Render a link the agent should follow
 * through a `Button`."
 * - `navigation`: in a `nav`, a navigation role, or a UI SDK navigation
 *   menu, menubar, toolbar or pagination.
 * - `action`: a primary call to action, in a dialog, drawer or popover, or
 *   in a card component.
 * - `footer`: in a `<footer>`, which never needs it.
 */
type LinkPlacement = "action" | "footer" | "navigation";

const NAVIGATION_ENTRIES = new Set([
  "@ui-sdk/react/menubar",
  "@ui-sdk/react/navigation-menu",
  "@ui-sdk/react/pagination",
  "@ui-sdk/react/toolbar",
]);
const ACTION_PARTS = new Set([
  "AlertDialogContent",
  "DialogContent",
  "DrawerContent",
  "PopoverContent",
]);
const CARD_PATTERN = /^Card(?:Footer|Actions|Content)?$/;

const getPartPlacement = (
  instance: UiSdkPartInstance
): LinkPlacement | null => {
  if (instance.entry && NAVIGATION_ENTRIES.has(instance.entry)) {
    return "navigation";
  }

  return ACTION_PARTS.has(instance.part) ? "action" : null;
};

const getElementPlacement = (
  opening: JsxOpeningLikeElement,
  parts: ReadonlyMap<Node, UiSdkPartInstance>
): LinkPlacement | null => {
  const part = parts.get(opening);

  if (part) {
    return getPartPlacement(part);
  }

  const tagName = getJsxTagName(opening) ?? "";
  const role = getJsxAttributeValue(opening, "role");

  if (tagName === "footer") {
    return "footer";
  }

  if (
    tagName === "nav" ||
    (role.kind === "static" && role.value === "navigation")
  ) {
    return "navigation";
  }

  return CARD_PATTERN.test(tagName) ? "action" : null;
};

const partsCache = new WeakMap<UiSdkIndex, Map<Node, UiSdkPartInstance>>();

const getPartsByOpening = (index: UiSdkIndex): Map<Node, UiSdkPartInstance> => {
  const cached = partsCache.get(index);

  if (cached) {
    return cached;
  }

  const parts = new Map<Node, UiSdkPartInstance>(
    index.partInstances.map((instance) => [instance.ast.opening, instance])
  );
  partsCache.set(index, parts);
  return parts;
};

/**
 * The nearest placement around a link's element, within its file, or
 * `null` for a link in prose or anywhere else. A `<footer>` anywhere around
 * it wins, so a footer's own `nav` never counts.
 */
const getLinkPlacement = (
  index: UiSdkIndex,
  opening: JsxOpeningLikeElement
): LinkPlacement | null => {
  const parts = getPartsByOpening(index);
  const start = isJsxOpeningElement(opening) ? opening.parent : opening;
  let nearest: LinkPlacement | null = null;

  for (let current = start.parent; current; current = current.parent) {
    const placement = isJsxElement(current)
      ? getElementPlacement(current.openingElement, parts)
      : null;

    if (placement === "footer") {
      return placement;
    }

    nearest ??= placement;
  }

  return nearest;
};

export type { LinkPlacement };
export { getLinkPlacement };
