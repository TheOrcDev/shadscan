import {
  type Expression,
  forEachChild,
  isBinaryExpression,
  isCallExpression,
  isConditionalExpression,
  isIdentifier,
  isJsxElement,
  isJsxExpression,
  isJsxFragment,
  isJsxText,
  isNoSubstitutionTemplateLiteral,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isStringLiteral,
  isTemplateExpression,
  type JsxChild,
  type Node,
  SyntaxKind,
} from "typescript";
import {
  findOwnedSourceScopes,
  getLineNumber,
  getSourceScopeMatchLine,
  type SourceScope,
} from "../ast";
import type { AuditRule } from "../audit";
import { fail, notApplicable, pass } from "./rule-result";

const STATUS_MESSAGE_PATTERN =
  /\b(?:setStatus|setMessage|statusMessage|successMessage|errorMessage|progressMessage)\b/;
const DYNAMIC_STATUS_PATTERN = new RegExp(
  `${STATUS_MESSAGE_PATTERN.source}|\\b(?:isPending|isLoading)\\s*\\?`
);
const ANNOUNCEMENT_PATTERN =
  /role\s*=\s*["'](?:status|alert)["']|aria-live\s*=|<(?:Toaster|ToastProvider)(?:\s|>)|\btoast(?:\.|\s*\()/;
const LOADING_FLAG_NAMES = new Set(["isLoading", "isPending"]);
const MESSAGE_IDENTIFIER_PATTERN = /(?:message|status|text|label)$/i;
const TRANSLATION_CALLEE_NAMES = new Set(["formatMessage", "t"]);

const unwrapParentheses = (expression: Expression): Expression => {
  let unwrapped = expression;

  while (isParenthesizedExpression(unwrapped)) {
    unwrapped = unwrapped.expression;
  }

  return unwrapped;
};

/**
 * True when the condition is truthy while loading, false when it is the
 * negated flag, and null when no loading flag decides the branch.
 */
const getLoadingPolarity = (expression: Expression): boolean | null => {
  const condition = unwrapParentheses(expression);

  if (
    isPrefixUnaryExpression(condition) &&
    condition.operator === SyntaxKind.ExclamationToken
  ) {
    const polarity = getLoadingPolarity(condition.operand);
    return polarity === null ? null : !polarity;
  }

  if (isIdentifier(condition)) {
    return LOADING_FLAG_NAMES.has(condition.text) ? true : null;
  }

  if (isPropertyAccessExpression(condition)) {
    return LOADING_FLAG_NAMES.has(condition.name.text) ? true : null;
  }

  if (
    !(
      isBinaryExpression(condition) &&
      (condition.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken ||
        condition.operatorToken.kind === SyntaxKind.BarBarToken)
    )
  ) {
    return null;
  }

  // `isLoading && x` / `isLoading || x` take the true branch while loading;
  // `data && !isLoading` / `!isLoading || x` take the false branch.
  const operandPolarities = [
    getLoadingPolarity(condition.left),
    getLoadingPolarity(condition.right),
  ];

  if (operandPolarities.includes(true)) {
    return true;
  }

  return operandPolarities.includes(false) ? false : null;
};

const isTranslationCall = (expression: Expression): boolean => {
  if (!isCallExpression(expression)) {
    return false;
  }

  const callee = expression.expression;
  const calleeName = isPropertyAccessExpression(callee)
    ? callee.name.text
    : null;

  return isIdentifier(callee)
    ? TRANSLATION_CALLEE_NAMES.has(callee.text)
    : Boolean(calleeName && TRANSLATION_CALLEE_NAMES.has(calleeName));
};

const childrenRenderText = (children: readonly JsxChild[]): boolean =>
  children.some((child) => {
    if (isJsxText(child)) {
      return child.text.trim().length > 0;
    }

    if (isJsxExpression(child)) {
      return Boolean(child.expression && rendersText(child.expression));
    }

    return (
      (isJsxElement(child) || isJsxFragment(child)) &&
      childrenRenderText(child.children)
    );
  });

/**
 * Whether a rendered branch carries words a screen reader would announce:
 * literal text, a translated string, or a message-shaped value. Skeletons,
 * spinners and other text-free placeholders are not status messages.
 */
function rendersText(expression: Expression): boolean {
  const branch = unwrapParentheses(expression);

  if (isStringLiteral(branch) || isNoSubstitutionTemplateLiteral(branch)) {
    return branch.text.trim().length > 0;
  }

  if (isTemplateExpression(branch) || isTranslationCall(branch)) {
    return true;
  }

  if (isIdentifier(branch)) {
    return MESSAGE_IDENTIFIER_PATTERN.test(branch.text);
  }

  if (isPropertyAccessExpression(branch)) {
    return MESSAGE_IDENTIFIER_PATTERN.test(branch.name.text);
  }

  if (isConditionalExpression(branch)) {
    return rendersText(branch.whenTrue) || rendersText(branch.whenFalse);
  }

  if (isBinaryExpression(branch)) {
    return (
      rendersText(branch.right) ||
      (branch.operatorToken.kind !== SyntaxKind.AmpersandAmpersandToken &&
        rendersText(branch.left))
    );
  }

  if (isJsxElement(branch) || isJsxFragment(branch)) {
    return childrenRenderText(branch.children);
  }

  return false;
}

/** Line of the first loading ternary in the scope whose loading branch renders text. */
const getTextualLoadingTernaryLine = (scope: SourceScope): number | null => {
  let line: number | null = null;

  const visit = (node: Node): void => {
    if (
      line !== null ||
      node.getEnd() < scope.start ||
      node.getStart(scope.file.sourceFile) > scope.end
    ) {
      return;
    }

    if (isConditionalExpression(node)) {
      const polarity = getLoadingPolarity(node.condition);
      let loadingBranch: Expression | null = null;

      if (polarity !== null) {
        loadingBranch = polarity ? node.whenTrue : node.whenFalse;
      }

      if (loadingBranch && rendersText(loadingBranch)) {
        line = getLineNumber(scope.file, node);
        return;
      }
    }

    forEachChild(node, visit);
  };

  visit(scope.file.sourceFile);
  return line;
};

const getStatusMessageLine = (scope: SourceScope): number | null => {
  if (STATUS_MESSAGE_PATTERN.test(scope.content)) {
    return getSourceScopeMatchLine(scope, STATUS_MESSAGE_PATTERN);
  }

  return getTextualLoadingTernaryLine(scope);
};

const statusMessagesAnnouncedRule: AuditRule = {
  adapters: ["core"],
  category: "accessibility",
  confidence: "medium",
  description:
    "Checks dynamic status messages for a live region or accessible toast channel.",
  id: "status-messages-announced",
  maxScore: 3,
  run: async ({ project }) => {
    const statusScopes = (
      await findOwnedSourceScopes(project, DYNAMIC_STATUS_PATTERN)
    ).flatMap((scope) => {
      const line = getStatusMessageLine(scope);
      return line === null ? [] : [{ ...scope, line }];
    });

    if (statusScopes.length === 0) {
      return notApplicable("No recognizable dynamic status message was found.");
    }

    for (const scope of statusScopes) {
      if (ANNOUNCEMENT_PATTERN.test(scope.content)) {
        continue;
      }

      return fail(
        "A dynamic status message has no local live region or accessible toast channel.",
        "Render updates in role=status/alert or aria-live, or deliver them through mounted accessible toast infrastructure.",
        {
          filePath: scope.file.filePath,
          line: scope.line,
        }
      );
    }

    const firstScope = statusScopes[0];
    return pass(
      "Dynamic status messaging has a programmatic announcement channel.",
      firstScope?.file.filePath,
      firstScope?.line
    );
  },
  severity: "warning",
  title: "status messages are announced",
};

export { statusMessagesAnnouncedRule };
