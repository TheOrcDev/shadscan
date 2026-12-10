import {
  type Expression,
  isArrowFunction,
  isBinaryExpression,
  isConditionalExpression,
  isFunctionExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxFragment,
  isJsxSelfClosingElement,
  isJsxText,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isStringLiteral,
  type JsxChild,
  type JsxOpeningLikeElement,
  type Node,
  SyntaxKind,
} from "typescript";
import { getJsxAttributeValue, getJsxTagName } from "../ast";
import { unwrapExpression } from "./project-index/syntax";

/**
 * What a JSX subtree says as visible text, for naming UI SDK controls.
 * - `static`: only literal text, joined and with whitespace collapsed.
 * - `dynamic`: some text comes from an expression (`{t("save")}`, `{label}`).
 *   It counts as a name, but can't be compared.
 * - `component`: no text, but a component child (`<SaveLabel />`) may render
 *   some, which can't be read statically.
 * - `function`: the children are a function of state.
 * - `none`: no text at all, like an icon on its own.
 */
type JsxTextValue =
  | { readonly kind: "component"; readonly tagName: string }
  | { readonly kind: "dynamic" }
  | { readonly kind: "function" }
  | { readonly kind: "none" }
  | { readonly kind: "static"; readonly value: string };

const WHITESPACE_PATTERN = /\s+/g;
const UPPERCASE_PATTERN = /^[A-Z]/;
/** Component names that are icons by convention, which render no text. */
const ICON_NAME_PATTERN = /(?:^Icon|Icon$|^Lucide|^Svg|Svg$|^Hero)/;
const NONE: JsxTextValue = { kind: "none" };
const DYNAMIC: JsxTextValue = { kind: "dynamic" };

const collapse = (text: string): string =>
  text.replace(WHITESPACE_PATTERN, " ").trim();

/**
 * Combines sibling values. Static text joins; any dynamic piece makes the
 * whole dynamic; a component or function child counts only without text.
 */
const combine = (values: readonly JsxTextValue[]): JsxTextValue => {
  const texts = values.flatMap((value) =>
    value.kind === "static" ? [value.value] : []
  );

  if (values.some((value) => value.kind === "dynamic")) {
    return DYNAMIC;
  }

  if (texts.length > 0) {
    return { kind: "static", value: collapse(texts.join(" ")) };
  }

  return (
    values.find((value) => value.kind === "function") ??
    values.find((value) => value.kind === "component") ??
    NONE
  );
};

const toStatic = (text: string): JsxTextValue =>
  collapse(text).length > 0 ? { kind: "static", value: collapse(text) } : NONE;

const isHidden = (opening: JsxOpeningLikeElement): boolean => {
  const hidden = getJsxAttributeValue(opening, "aria-hidden");
  return (
    hidden.kind === "static" &&
    (hidden.value === true || hidden.value === "true")
  );
};

const readAltText = (opening: JsxOpeningLikeElement): JsxTextValue => {
  const alt = getJsxAttributeValue(opening, "alt");

  if (alt.kind === "dynamic") {
    return DYNAMIC;
  }

  return alt.kind === "static" && typeof alt.value === "string"
    ? toStatic(alt.value)
    : NONE;
};

const readSelfClosing = (opening: JsxOpeningLikeElement): JsxTextValue => {
  const tagName = getJsxTagName(opening) ?? "";

  if (isHidden(opening)) {
    return NONE;
  }

  if (tagName === "img") {
    return readAltText(opening);
  }

  return UPPERCASE_PATTERN.test(tagName) && !ICON_NAME_PATTERN.test(tagName)
    ? { kind: "component", tagName }
    : NONE;
};

interface ReadOptions {
  /** A subtree to leave out, such as the control inside its own label. */
  readonly skip?: Node | null;
  /**
   * Childless elements that show data as text, like a self-closing
   * `<AutocompleteItemText />`, which renders its item's label.
   */
  readonly textElements?: ReadonlySet<Node>;
}

const readExpression = (
  expression: Expression,
  options: ReadOptions
): JsxTextValue => {
  const value = unwrapExpression(expression);

  if (isStringLiteral(value) || isNoSubstitutionTemplateLiteral(value)) {
    return toStatic(value.text);
  }

  if (isNumericLiteral(value)) {
    return toStatic(value.text);
  }

  if (
    value.kind === SyntaxKind.FalseKeyword ||
    value.kind === SyntaxKind.TrueKeyword ||
    value.kind === SyntaxKind.NullKeyword ||
    (isIdentifier(value) && value.text === "undefined")
  ) {
    return NONE;
  }

  if (isArrowFunction(value) || isFunctionExpression(value)) {
    return { kind: "function" };
  }

  if (
    isJsxElement(value) ||
    isJsxFragment(value) ||
    isJsxSelfClosingElement(value)
  ) {
    return readJsxChild(value, options);
  }

  if (isConditionalExpression(value)) {
    return readBranches([value.whenTrue, value.whenFalse], options);
  }

  if (
    isBinaryExpression(value) &&
    (value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken ||
      value.operatorToken.kind === SyntaxKind.BarBarToken ||
      value.operatorToken.kind === SyntaxKind.QuestionQuestionToken)
  ) {
    return value.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken
      ? readBranches([value.right], options)
      : readBranches([value.left, value.right], options);
  }

  // `{t("save")}`, `{label}`, `{children}`, `{items.map(...)}`.
  return DYNAMIC;
};

/** A branch with text makes the value dynamic: which one shows isn't known. */
const readBranches = (
  branches: readonly Expression[],
  options: ReadOptions
): JsxTextValue => {
  const values = branches.map((branch) => readExpression(branch, options));

  if (
    values.some((value) => value.kind === "static" || value.kind === "dynamic")
  ) {
    return DYNAMIC;
  }

  return combine(values);
};

function readJsxChild(child: Node, options: ReadOptions): JsxTextValue {
  if (child === options.skip) {
    return NONE;
  }

  if (isJsxText(child)) {
    return toStatic(child.text);
  }

  if (isJsxExpression(child)) {
    return child.expression ? readExpression(child.expression, options) : NONE;
  }

  if (isJsxSelfClosingElement(child)) {
    return options.textElements?.has(child) ? DYNAMIC : readSelfClosing(child);
  }

  if (isJsxElement(child)) {
    return isHidden(child.openingElement)
      ? NONE
      : readJsxChildren(child.children, options);
  }

  if (isJsxFragment(child)) {
    return readJsxChildren(child.children, options);
  }

  return NONE;
}

/** The visible text of JSX children. */
const readJsxChildren = (
  children: readonly JsxChild[],
  options: ReadOptions = {}
): JsxTextValue =>
  combine(children.map((child) => readJsxChild(child, options)));

/**
 * The visible text of an element's children, from its `children` or its
 * `children` prop.
 */
const readElementText = (
  element: Node,
  options: ReadOptions = {}
): JsxTextValue => {
  if (isJsxElement(element)) {
    const own = readJsxChildren(element.children, options);

    return own.kind === "none"
      ? readAttributeText(element.openingElement, "children")
      : own;
  }

  return isJsxSelfClosingElement(element)
    ? readAttributeText(element, "children")
    : NONE;
};

/**
 * A string attribute as text: `aria-label="Save"` is static, an expression
 * is dynamic, and an empty or absent value is none.
 */
const readAttributeText = (
  opening: JsxOpeningLikeElement,
  name: string
): JsxTextValue => {
  for (const property of opening.attributes.properties) {
    if (!isJsxAttribute(property) || property.name.getText() !== name) {
      continue;
    }

    const { initializer } = property;

    if (!initializer) {
      return NONE;
    }

    if (isStringLiteral(initializer)) {
      return toStatic(initializer.text);
    }

    if (isJsxExpression(initializer) && initializer.expression) {
      return readExpression(initializer.expression, {});
    }

    return NONE;
  }

  return NONE;
};

/** Whether a value is a name the bridge can use. */
const isNamedText = (value: JsxTextValue): boolean =>
  value.kind === "static" || value.kind === "dynamic";

export type { JsxTextValue };
export { isNamedText, readAttributeText, readElementText, readJsxChildren };
