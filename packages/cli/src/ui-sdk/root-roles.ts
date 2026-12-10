import type { Node } from "typescript";
import {
  getEntryExpression,
  getObjectEntry,
  getReturnedObjectLiteral,
  getStaticString,
} from "./project-index/syntax";
import type {
  UiSdkIndex,
  UiSdkLocation,
  UiSdkPartInstance,
  UiSdkPartsMap,
  UiSdkSlot,
} from "./project-index/types";

const ROOT_PART = "Root";
const ROOT_SLOT = "root";
const CORE_PACKAGE_PREFIX = "@ui-sdk/core";

/**
 * Roles that don't take their name from their content, so they need
 * `aria-label` or a label pointing at them. [docs:radio] "Without a field,
 * name it with `aria-label` or `aria-labelledby`."
 */
const AUTHOR_NAMED_ROLES = new Set([
  "alertdialog",
  "combobox",
  "dialog",
  "grid",
  "group",
  "listbox",
  "menu",
  "menubar",
  "radiogroup",
  "searchbox",
  "slider",
  "spinbutton",
  "tablist",
  "textbox",
  "toolbar",
  "tree",
  "treegrid",
]);
/** Roles named by their text, or by `aria-label` when they have none. */
const CONTENT_NAMED_ROLES = new Set([
  "button",
  "checkbox",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "switch",
  "tab",
  "treeitem",
]);

/**
 * The role of a `createParts` root, from its primitive's `root` slot.
 * - `group`: an author-named role (`radiogroup`, `toolbar`, …).
 * - `content`: a role named by its text (`button`, `switch`, …).
 * - `boundary`: the primitive can't be read, so its role isn't known.
 */
type RootRole =
  | {
      readonly definition: UiSdkLocation;
      readonly kind: "content" | "group";
      readonly role: string;
    }
  | {
      readonly definition: UiSdkLocation | null;
      readonly kind: "boundary";
      readonly message: string;
    };

/** `role` on the slot, or in what its `attrs` returns (the docs' rating). */
const readSlotRole = (slot: UiSdkSlot): string | null => {
  if (slot.role.kind === "static" && typeof slot.role.value === "string") {
    return slot.role.value;
  }

  const attrs = getReturnedObjectLiteral(slot.ast.attrs as Node | null);
  return attrs
    ? getStaticString(getEntryExpression(getObjectEntry(attrs, "role")))
    : null;
};

const getPrimitiveBoundary = (
  index: UiSdkIndex,
  partsMap: UiSdkPartsMap
): RootRole | null => {
  const { primitive } = partsMap;

  if (primitive.kind === "resolved") {
    return null;
  }

  // Core's own primitives (`@ui-sdk/core/label`) behave like the shipped
  // components, which the manifest describes; they aren't a boundary.
  if (
    primitive.kind === "outside-scan" &&
    primitive.specifier.startsWith(CORE_PACKAGE_PREFIX)
  ) {
    return null;
  }

  const boundary = index.boundaries.find(
    (candidate) =>
      candidate.file === partsMap.file &&
      (candidate.reason === "primitive-outside-scan" ||
        candidate.reason === "primitive-unresolved") &&
      candidate.line === partsMap.line
  );

  return {
    definition: null,
    kind: "boundary",
    message:
      boundary?.message ??
      "The primitive passed to createParts can't be read, so its root's role isn't known.",
  };
};

/**
 * The naming role of a `createParts` root instance, or `null` when the
 * instance isn't one or its role needs no name check.
 */
const getCreatePartsRootRole = (
  index: UiSdkIndex,
  instance: UiSdkPartInstance
): RootRole | null => {
  if (instance.partsMap === null || instance.part !== ROOT_PART) {
    return null;
  }

  const partsMap = index.partsMaps.find(
    (candidate) => candidate.id === instance.partsMap
  );

  if (!partsMap) {
    return null;
  }

  const boundary = getPrimitiveBoundary(index, partsMap);

  if (boundary || partsMap.primitive.kind !== "resolved") {
    return boundary;
  }

  const primitiveId = partsMap.primitive.primitive;
  const primitive = index.primitives.find(
    (candidate) => candidate.id === primitiveId
  );
  const slot = primitive?.slots?.find(
    (candidate) => candidate.name === ROOT_SLOT
  );
  const role = slot ? readSlotRole(slot) : null;

  if (!(primitive && slot && role)) {
    return null;
  }

  const definition = {
    column: primitive.column,
    file: primitive.file,
    line: slot.line,
  };

  if (AUTHOR_NAMED_ROLES.has(role)) {
    return { definition, kind: "group", role };
  }

  return CONTENT_NAMED_ROLES.has(role)
    ? { definition, kind: "content", role }
    : null;
};

export type { RootRole };
export { getCreatePartsRootRole };
