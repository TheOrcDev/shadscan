import {
  type BinaryExpression,
  type Expression,
  isBinaryExpression,
  isBlock,
  isConditionalExpression,
  isIdentifier,
  isIfStatement,
  isPrefixUnaryExpression,
  isReturnStatement,
  isSourceFile,
  isThrowStatement,
  type Node,
  type SourceFile,
  type Statement,
  SyntaxKind,
} from "typescript";
import { getCompactText, getStaticString, unwrapExpression } from "./syntax";
import type { UiSdkGuard } from "./types";

const ALWAYS_DEVELOPMENT_FLAGS = new Set([
  "__DEV__",
  "import.meta.env.DEV",
  "import.meta.hot",
  "import.meta.webpackHot",
]);
const ALWAYS_PRODUCTION_FLAGS = new Set(["import.meta.env.PROD"]);
const ENVIRONMENT_NAMES = new Set([
  "import.meta.env.MODE",
  "import.meta.env.NODE_ENV",
  "process.env.NODE_ENV",
]);
const EQUALITY_OPERATORS = new Set([
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.EqualsEqualsToken,
]);
const INEQUALITY_OPERATORS = new Set([
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
]);

const WHITESPACE_PATTERN = /\s+/g;

type Environment = "development" | "production";

const getFlagText = (expression: Expression): string =>
  unwrapExpression(expression).getText().replace(WHITESPACE_PATTERN, "");

/** For `process.env.NODE_ENV === "production"`, the environment it names. */
const readEnvironmentComparison = (
  expression: BinaryExpression
): { environment: Environment; equal: boolean } | null => {
  const operator = expression.operatorToken.kind;
  const equal = EQUALITY_OPERATORS.has(operator);

  if (!(equal || INEQUALITY_OPERATORS.has(operator))) {
    return null;
  }

  const [nameSide, valueSide] = ENVIRONMENT_NAMES.has(
    getFlagText(expression.left)
  )
    ? [expression.left, expression.right]
    : [expression.right, expression.left];

  if (!ENVIRONMENT_NAMES.has(getFlagText(nameSide))) {
    return null;
  }

  const value = getStaticString(valueSide);

  if (value !== "development" && value !== "production") {
    return null;
  }

  return { environment: value, equal };
};

/**
 * Which environment a truthy `expression` proves, or null. `!x` and the
 * other operand of `&&` carry the proof through.
 */
const getProvenEnvironment = (expression: Expression): Environment | null => {
  const unwrapped = unwrapExpression(expression);
  const flag = getFlagText(unwrapped);

  if (ALWAYS_DEVELOPMENT_FLAGS.has(flag)) {
    return "development";
  }

  if (ALWAYS_PRODUCTION_FLAGS.has(flag)) {
    return "production";
  }

  if (
    isPrefixUnaryExpression(unwrapped) &&
    unwrapped.operator === SyntaxKind.ExclamationToken
  ) {
    const inner = getProvenEnvironment(unwrapped.operand);
    if (inner === null) {
      return null;
    }
    return inner === "development" ? "production" : "development";
  }

  if (!isBinaryExpression(unwrapped)) {
    return null;
  }

  if (unwrapped.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken) {
    return (
      getProvenEnvironment(unwrapped.left) ??
      getProvenEnvironment(unwrapped.right)
    );
  }

  const comparison = readEnvironmentComparison(unwrapped);

  if (!comparison) {
    return null;
  }

  if (comparison.equal) {
    return comparison.environment;
  }

  return comparison.environment === "production" ? "development" : "production";
};

/** Whether `condition` being `holds` proves a development build. */
const provesDevelopment = (condition: Expression, holds: boolean): boolean => {
  if (holds) {
    return getProvenEnvironment(condition) === "development";
  }

  // `if (import.meta.env.PROD) return` guards what follows; so does
  // `if (!import.meta.env.DEV) return`.
  return getProvenEnvironment(condition) === "production";
};

interface GuardStep {
  readonly condition: Expression;
  readonly holds: boolean;
}

const isExitStatement = (statement: Statement): boolean => {
  if (isReturnStatement(statement) || isThrowStatement(statement)) {
    return true;
  }

  return (
    isBlock(statement) &&
    statement.statements.length === 1 &&
    isExitStatement(statement.statements[0] as Statement)
  );
};

/** Early exits before `statement` in its block: `if (prod) return;`. */
const getEarlyExitSteps = (statement: Node, parent: Node): GuardStep[] => {
  if (!(isBlock(parent) || isSourceFile(parent))) {
    return [];
  }

  const steps: GuardStep[] = [];

  for (const sibling of parent.statements) {
    if (sibling === statement) {
      break;
    }

    if (
      isIfStatement(sibling) &&
      !sibling.elseStatement &&
      isExitStatement(sibling.thenStatement)
    ) {
      steps.push({ condition: sibling.expression, holds: false });
    }
  }

  return steps;
};

const getGuardSteps = (child: Node, parent: Node): GuardStep[] => {
  if (isIfStatement(parent) && child !== parent.expression) {
    return [
      { condition: parent.expression, holds: child === parent.thenStatement },
    ];
  }

  if (isConditionalExpression(parent) && child !== parent.condition) {
    return [{ condition: parent.condition, holds: child === parent.whenTrue }];
  }

  if (isBinaryExpression(parent) && child === parent.right) {
    const operator = parent.operatorToken.kind;

    if (operator === SyntaxKind.AmpersandAmpersandToken) {
      return [{ condition: parent.left, holds: true }];
    }

    if (
      operator === SyntaxKind.BarBarToken ||
      operator === SyntaxKind.QuestionQuestionToken
    ) {
      return [{ condition: parent.left, holds: false }];
    }
  }

  return getEarlyExitSteps(child, parent);
};

/**
 * The guard around `node`: the conditions every enclosing `if`, ternary,
 * `&&` or early return puts on it, up to the top of the file. A development
 * check anywhere on the way wins; otherwise the nearest other condition is
 * reported.
 */
const getGuard = (sourceFile: SourceFile, node: Node): UiSdkGuard => {
  let nearestCondition: Expression | null = null;
  let child = node;

  while (child.parent) {
    const parent = child.parent;

    for (const step of getGuardSteps(child, parent)) {
      if (provesDevelopment(step.condition, step.holds)) {
        return {
          condition: getCompactText(sourceFile, step.condition),
          kind: "development",
        };
      }

      nearestCondition ??= step.condition;
    }

    child = parent;
  }

  return nearestCondition
    ? {
        condition: getCompactText(sourceFile, nearestCondition),
        kind: "condition",
      }
    : { kind: "none" };
};

/** Whether an identifier names `window`, `globalThis` or `self`. */
const getGlobalTarget = (
  expression: Expression
): "globalThis" | "self" | "window" | null => {
  const unwrapped = unwrapExpression(expression);

  if (!isIdentifier(unwrapped)) {
    return null;
  }

  const { text } = unwrapped;
  return text === "window" || text === "globalThis" || text === "self"
    ? text
    : null;
};

export { getGlobalTarget, getGuard };
