import {
  type ArrowFunction,
  type Expression,
  type FunctionExpression,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isComputedPropertyName,
  isConditionalExpression,
  isElementAccessExpression,
  isExpressionStatement,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isJsxElement,
  isJsxFragment,
  isJsxSelfClosingElement,
  isMethodDeclaration,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSatisfiesExpression,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSpreadAssignment,
  isStringLiteral,
  isTemplateExpression,
  isTypeAssertionExpression,
  type MethodDeclaration,
  type Node,
  type ObjectLiteralExpression,
  type PropertyName,
  type SourceFile,
  SyntaxKind,
} from "typescript";
import type {
  UiSdkExpressionKind,
  UiSdkStaticList,
  UiSdkStaticString,
  UiSdkStaticValue,
} from "./types";

const WHITESPACE_PATTERN = /\s+/g;

type FunctionLikeNode = ArrowFunction | FunctionExpression | MethodDeclaration;

interface ObjectEntry {
  /** `null` for a spread, or a computed key that isn't a literal. */
  readonly name: string | null;
  readonly node: Node;
  readonly spread: boolean;
  /** The value expression, or the method itself for a method or accessor. */
  readonly value: Node;
}

/** Strips parentheses, `as`, `satisfies`, `!` and `<T>` assertions. */
const unwrapExpression = (expression: Expression): Expression => {
  let current = expression;

  while (
    isParenthesizedExpression(current) ||
    isAsExpression(current) ||
    isSatisfiesExpression(current) ||
    isNonNullExpression(current) ||
    isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }

  return current;
};

const getPropertyNameText = (name: PropertyName): string | null => {
  if (
    isIdentifier(name) ||
    isStringLiteral(name) ||
    isNumericLiteral(name) ||
    isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }

  if (name.kind === SyntaxKind.PrivateIdentifier) {
    return null;
  }

  if (isComputedPropertyName(name)) {
    const expression = unwrapExpression(name.expression);
    return isStringLiteral(expression) ||
      isNoSubstitutionTemplateLiteral(expression)
      ? expression.text
      : null;
  }

  return null;
};

const getObjectEntries = (object: ObjectLiteralExpression): ObjectEntry[] =>
  object.properties.map((property): ObjectEntry => {
    if (isSpreadAssignment(property)) {
      return {
        name: null,
        node: property,
        spread: true,
        value: property.expression,
      };
    }

    if (isShorthandPropertyAssignment(property)) {
      return {
        name: property.name.text,
        node: property,
        spread: false,
        value: property.name,
      };
    }

    const name = property.name ? getPropertyNameText(property.name) : null;
    const value = isPropertyAssignment(property)
      ? property.initializer
      : property;
    return { name, node: property, spread: false, value };
  });

const getObjectEntry = (
  object: ObjectLiteralExpression,
  name: string
): ObjectEntry | null =>
  getObjectEntries(object).find((entry) => entry.name === name) ?? null;

/** An entry's value as an expression, or `null` for methods and accessors. */
const getEntryExpression = (entry: ObjectEntry | null): Expression | null => {
  if (!entry) {
    return null;
  }

  const { value } = entry;
  return isMethodDeclaration(value) ||
    isGetAccessorDeclaration(value) ||
    isSetAccessorDeclaration(value)
    ? null
    : (value as Expression);
};

const isFunctionLikeNode = (node: Node): node is FunctionLikeNode =>
  isArrowFunction(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

/** Whether an object entry's value is a function (or a method). */
const isFunctionEntry = (entry: ObjectEntry): boolean => {
  if (isMethodDeclaration(entry.value)) {
    return true;
  }

  const expression = getEntryExpression(entry);
  return expression ? isFunctionLikeNode(unwrapExpression(expression)) : false;
};

const getStaticString = (expression: Expression | null): string | null => {
  if (!expression) {
    return null;
  }

  const unwrapped = unwrapExpression(expression);
  return isStringLiteral(unwrapped) ||
    isNoSubstitutionTemplateLiteral(unwrapped)
    ? unwrapped.text
    : null;
};

/** Reads a literal, or returns `null` when the expression isn't one. */
const getStaticValue = (
  expression: Expression
): { value: UiSdkStaticValue } | null => {
  const unwrapped = unwrapExpression(expression);
  const text = getStaticString(unwrapped);

  if (text !== null) {
    return { value: text };
  }

  if (isNumericLiteral(unwrapped)) {
    return { value: Number(unwrapped.text) };
  }

  switch (unwrapped.kind) {
    case SyntaxKind.TrueKeyword:
      return { value: true };
    case SyntaxKind.FalseKeyword:
      return { value: false };
    case SyntaxKind.NullKeyword:
      return { value: null };
    default:
      break;
  }

  return isIdentifier(unwrapped) && unwrapped.text === "undefined"
    ? { value: undefined }
    : null;
};

const getStaticStringList = (
  expression: Expression | null
): string[] | null => {
  if (!expression) {
    return null;
  }

  const unwrapped = unwrapExpression(expression);

  if (!isArrayLiteralExpression(unwrapped)) {
    return null;
  }

  const values: string[] = [];

  for (const element of unwrapped.elements) {
    const value = getStaticString(element);

    if (value === null) {
      return null;
    }

    values.push(value);
  }

  return values;
};

const toStaticList = (expression: Expression | null): UiSdkStaticList => {
  if (!expression) {
    return { kind: "absent" };
  }

  const values = getStaticStringList(expression);
  return values ? { kind: "static", values } : { kind: "dynamic" };
};

const toStaticString = (expression: Expression | null): UiSdkStaticString => {
  if (!expression) {
    return { kind: "absent" };
  }

  const value = getStaticString(expression);
  return value === null ? { kind: "dynamic" } : { kind: "static", value };
};

/**
 * The expression a function returns: its expression body, or the last
 * `return` among its body's top-level statements.
 */
const getReturnedExpression = (fn: Node): Expression | null => {
  if (!isFunctionLikeNode(fn)) {
    return null;
  }

  const { body } = fn;

  if (!body) {
    return null;
  }

  if (!isBlock(body)) {
    return body;
  }

  for (let index = body.statements.length - 1; index >= 0; index -= 1) {
    const statement = body.statements[index];

    if (statement && isReturnStatement(statement)) {
      return statement.expression ?? null;
    }
  }

  return null;
};

/** The object literal a function returns, or `null`. */
const getReturnedObjectLiteral = (
  fn: Node | null
): ObjectLiteralExpression | null => {
  if (!fn) {
    return null;
  }

  const target = isFunctionLikeNode(fn)
    ? fn
    : unwrapExpression(fn as Expression);
  const returned = getReturnedExpression(target);

  if (!returned) {
    return null;
  }

  const unwrapped = unwrapExpression(returned);
  return isObjectLiteralExpression(unwrapped) ? unwrapped : null;
};

const isLogicalOperator = (kind: SyntaxKind): boolean =>
  kind === SyntaxKind.AmpersandAmpersandToken ||
  kind === SyntaxKind.BarBarToken ||
  kind === SyntaxKind.QuestionQuestionToken;

const classifyExpression = (expression: Expression): UiSdkExpressionKind => {
  const unwrapped = unwrapExpression(expression);

  if (isFunctionLikeNode(unwrapped)) {
    return "function";
  }

  if (
    isJsxElement(unwrapped) ||
    isJsxSelfClosingElement(unwrapped) ||
    isJsxFragment(unwrapped)
  ) {
    return "element";
  }

  if (isConditionalExpression(unwrapped)) {
    return "conditional";
  }

  if (
    isBinaryExpression(unwrapped) &&
    isLogicalOperator(unwrapped.operatorToken.kind)
  ) {
    return "logical";
  }

  if (isTemplateExpression(unwrapped)) {
    return "template";
  }

  if (isIdentifier(unwrapped)) {
    return "identifier";
  }

  if (
    isPropertyAccessExpression(unwrapped) ||
    isElementAccessExpression(unwrapped)
  ) {
    return "member";
  }

  if (isCallExpression(unwrapped)) {
    return "call";
  }

  if (isObjectLiteralExpression(unwrapped)) {
    return "object";
  }

  return isArrayLiteralExpression(unwrapped) ? "array" : "other";
};

const hasUseClientDirective = (sourceFile: SourceFile): boolean => {
  for (const statement of sourceFile.statements) {
    if (
      !(
        isExpressionStatement(statement) &&
        isStringLiteral(statement.expression)
      )
    ) {
      return false;
    }

    if (statement.expression.text === "use client") {
      return true;
    }
  }

  return false;
};

/** 1-based line and column of a node's start. */
const getNodePosition = (
  sourceFile: SourceFile,
  node: Node
): { column: number; line: number } => {
  const position = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile)
  );
  return { column: position.character + 1, line: position.line + 1 };
};

/** Source text with whitespace runs collapsed, for stable messages. */
const getCompactText = (sourceFile: SourceFile, node: Node): string =>
  node.getText(sourceFile).replace(WHITESPACE_PATTERN, " ").trim();

export type { FunctionLikeNode, ObjectEntry };
export {
  classifyExpression,
  getCompactText,
  getEntryExpression,
  getNodePosition,
  getObjectEntries,
  getObjectEntry,
  getPropertyNameText,
  getReturnedExpression,
  getReturnedObjectLiteral,
  getStaticString,
  getStaticStringList,
  getStaticValue,
  hasUseClientDirective,
  isFunctionEntry,
  isFunctionLikeNode,
  isLogicalOperator,
  toStaticList,
  toStaticString,
  unwrapExpression,
};
