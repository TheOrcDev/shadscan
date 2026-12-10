import {
  type Expression,
  isArrowFunction,
  isFunctionDeclaration,
  isFunctionExpression,
  isJsxAttribute,
  isJsxAttributes,
  isJsxElement,
  isJsxExpression,
  isJsxSelfClosingElement,
  isMethodDeclaration,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isParenthesizedExpression,
  isStringLiteral,
  type JsxElement,
  type JsxOpeningLikeElement,
  type JsxSelfClosingElement,
  type Node,
  type SourceFile,
} from "typescript";
import {
  getJsxAttributeValue,
  getJsxTagName,
  WALK_SKIP_CHILDREN,
  walkNodes,
} from "../ast";
import { unwrapExpression } from "./project-index/syntax";
import type { UiSdkBoundary, UiSdkPartInstance } from "./project-index/types";

type JsxElementNode = JsxElement | JsxSelfClosingElement;

const UPPERCASE_PATTERN = /^[A-Z]/;
const ICON_NAME_PATTERN = /(?:^Icon|Icon$|^Lucide|^Svg|Svg$|^Hero)/;
const HIDDEN_MARK = "data-agent-hidden";

const getOpening = (element: JsxElementNode): JsxOpeningLikeElement =>
  isJsxElement(element) ? element.openingElement : element;

const isFunctionBoundary = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

/** Whether agents can't see the instance: `data-agent-hidden` or `aria-hidden`. */
const isHiddenFromAgents = (instance: UiSdkPartInstance): boolean => {
  const hidden = getJsxAttributeValue(instance.ast.opening, "aria-hidden");

  return (
    instance.ancestorMarks.includes(HIDDEN_MARK) ||
    instance.attributes.some((attribute) => attribute.name === HIDDEN_MARK) ||
    (hidden.kind === "static" &&
      (hidden.value === true || hidden.value === "true"))
  );
};

/**
 * The element whose `render` prop holds `element`
 * (`<ToolbarButton render={<SelectTrigger />} aria-label="Zoom">`), or `null`.
 */
const getRenderHost = (element: Node): JsxOpeningLikeElement | null => {
  let current: Node | undefined = element.parent;

  while (current && isParenthesizedExpression(current)) {
    current = current.parent;
  }

  const attribute = current && isJsxExpression(current) ? current.parent : null;

  if (
    !(attribute && isJsxAttribute(attribute)) ||
    attribute.name.getText() !== "render"
  ) {
    return null;
  }

  return attribute.parent.parent;
};

/**
 * Whether the instance is another part's `render` element
 * (`<DialogTrigger render={<Button />}>`): the part it renders for is the
 * control, and takes its name.
 */
const isRenderElement = (instance: UiSdkPartInstance): boolean =>
  getRenderHost(instance.ast.element) !== null;

/**
 * Why a spread on the instance may supply one of `keys`, or `null`. A spread
 * the index can't read cites the index's boundary message.
 */
const getSpreadBoundary = (
  instance: UiSdkPartInstance,
  keys: readonly string[],
  boundaries: readonly UiSdkBoundary[]
): string | null => {
  for (const spread of instance.spreads) {
    if (spread.keys === null) {
      const boundary = boundaries.find(
        (candidate) =>
          candidate.reason === "unresolvable-spread" &&
          candidate.file === instance.file &&
          candidate.subject === `<${instance.tagName}>` &&
          candidate.line >= instance.line
      );

      return (
        boundary?.message ??
        `A spread on <${instance.tagName}> can't be read statically, so it may set any prop.`
      );
    }

    const supplied = spread.keys.find((key) => keys.includes(key));

    if (supplied) {
      return `A spread on <${instance.tagName}> sets \`${supplied}\` to a value that can't be read statically.`;
    }
  }

  return null;
};

/**
 * The element an instance's `render` prop holds (`render={<Link href="/" />}`),
 * or `null`.
 */
const getRenderElement = (
  instance: UiSdkPartInstance
): JsxElementNode | null => {
  const attribute = instance.attributes.find(
    (candidate) => candidate.name === "render"
  )?.ast.attribute;
  const initializer = attribute?.initializer;

  if (
    !(initializer && isJsxExpression(initializer) && initializer.expression)
  ) {
    return null;
  }

  const expression = unwrapExpression(initializer.expression);

  return isJsxElement(expression) || isJsxSelfClosingElement(expression)
    ? expression
    : null;
};

/** The nearest enclosing native `<label>`, within the same component. */
const getWrappingNativeLabel = (element: Node): JsxElement | null => {
  let current = element.parent;

  while (current && !isFunctionBoundary(current)) {
    if (
      isJsxElement(current) &&
      getJsxTagName(current.openingElement) === "label"
    ) {
      return current;
    }

    current = current.parent;
  }

  return null;
};

interface LabelTarget {
  readonly element: JsxElementNode;
  /** The static `htmlFor`, or `null` when it's an expression. */
  readonly target: string | null;
}

const labelTargetCache = new WeakMap<SourceFile, LabelTarget[]>();

const readLabelTarget = (
  opening: JsxOpeningLikeElement
): string | null | undefined => {
  for (const name of ["htmlFor", "for"]) {
    const value = getJsxAttributeValue(opening, name);

    if (value.kind === "dynamic") {
      return null;
    }

    if (value.kind === "static" && typeof value.value === "string") {
      return value.value;
    }
  }

  return;
};

/**
 * Every element in a file with `htmlFor` (a native `<label>` or a `Label`
 * part), so a control's `id` can be matched to the label that names it.
 */
const getLabelTargets = (sourceFile: SourceFile): LabelTarget[] => {
  const cached = labelTargetCache.get(sourceFile);

  if (cached) {
    return cached;
  }

  const targets: LabelTarget[] = [];

  walkNodes(sourceFile, (node) => {
    if (!(isJsxElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const target = readLabelTarget(getOpening(node));

    if (target !== undefined) {
      targets.push({ element: node, target });
    }
  });

  labelTargetCache.set(sourceFile, targets);
  return targets;
};

/** The label whose `htmlFor` points at the instance's `id`, or `null`. */
const getPointingLabel = (
  instance: UiSdkPartInstance
): JsxElementNode | null => {
  const id = getJsxAttributeValue(instance.ast.opening, "id");

  if (id.kind === "absent") {
    return null;
  }

  const targets = getLabelTargets(instance.ast.element.getSourceFile());
  const staticId =
    id.kind === "static" && typeof id.value === "string" ? id.value : null;

  // A dynamic `id` (`useId()`) can't be matched exactly; a label with a
  // dynamic `htmlFor` in the same file most likely points at it.
  const match = targets.find((label) =>
    staticId === null ? label.target === null : label.target === staticId
  );

  return match?.element ?? null;
};

const isLiteralExpression = (expression: Expression): boolean => {
  const value = unwrapExpression(expression);

  return (
    isStringLiteral(value) ||
    isNoSubstitutionTemplateLiteral(value) ||
    isNumericLiteral(value)
  );
};

/**
 * What in `element`'s children may hold a label part the index can't see:
 * a component that isn't a UI SDK part (`<DialogHeader />`) or an expression
 * (`{children}`). `null` when every child is visible.
 */
const getOpaqueChild = (
  element: JsxElementNode,
  partElements: ReadonlySet<Node>
): string | null => {
  if (!isJsxElement(element)) {
    return null;
  }

  let found: string | null = null;

  walkNodes(element, (node) => {
    if (found !== null || isJsxAttributes(node)) {
      return WALK_SKIP_CHILDREN;
    }

    if (node === element) {
      return;
    }

    if (
      isJsxExpression(node) &&
      node.expression &&
      !isLiteralExpression(node.expression)
    ) {
      found = `{${node.expression.getText()}}`;
      return WALK_SKIP_CHILDREN;
    }

    if (
      (isJsxElement(node) || isJsxSelfClosingElement(node)) &&
      !partElements.has(node)
    ) {
      const tagName = getJsxTagName(getOpening(node)) ?? "";

      if (UPPERCASE_PATTERN.test(tagName) && !ICON_NAME_PATTERN.test(tagName)) {
        found = `<${tagName}>`;
        return WALK_SKIP_CHILDREN;
      }
    }

    return;
  });

  return found;
};

export type { JsxElementNode };
export {
  getOpaqueChild,
  getOpening,
  getPointingLabel,
  getRenderElement,
  getRenderHost,
  getSpreadBoundary,
  getWrappingNativeLabel,
  isHiddenFromAgents,
  isRenderElement,
};
