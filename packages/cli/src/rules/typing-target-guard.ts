import {
  type CallExpression,
  type Expression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isIdentifier,
  isIfStatement,
  isParenthesizedExpression,
  isReturnStatement,
  isThrowStatement,
  type Node,
  SyntaxKind,
} from "typescript";
import {
  getNamedFunctionDeclarations,
  getRangeWalkRoot,
  type ParsedSourceFile,
  type SourceScope,
  walkNodes,
} from "../ast";

const TYPING_TARGET_PATTERNS = [
  /(?:\bINPUT\b|HTMLInputElement|(?:closest|matches)\s*\([^)]*\binput\b)/i,
  /(?:\bTEXTAREA\b|HTMLTextAreaElement|(?:closest|matches)\s*\([^)]*\btextarea\b)/i,
  /(?:\bSELECT\b|HTMLSelectElement|(?:closest|matches)\s*\([^)]*\bselect\b)/i,
  /(?:isContentEditable|contenteditable)/i,
] as const;
const TARGET_ARGUMENT_PATTERN = /\btarget\b/;

interface TargetPredicateCall {
  call: CallExpression;
  name: string;
}

const resolveLocalFunction = (
  file: ParsedSourceFile,
  name: string,
  referencePosition: number
): Node | null => {
  const declarations = getNamedFunctionDeclarations(file.sourceFile, name)
    .filter(
      ({ bindingStart }) =>
        bindingStart === null || bindingStart <= referencePosition
    )
    .map(({ node }) => node);

  return (
    declarations.sort(
      (left, right) =>
        Math.abs(left.getStart(file.sourceFile) - referencePosition) -
        Math.abs(right.getStart(file.sourceFile) - referencePosition)
    )[0] ?? null
  );
};

const statementExits = (node: Node): boolean => {
  if (isReturnStatement(node) || isThrowStatement(node)) {
    return true;
  }

  return (
    isBlock(node) &&
    node.statements.some(
      (statement) => isReturnStatement(statement) || isThrowStatement(statement)
    )
  );
};

const hasCompleteTypingTargetCheck = (content: string): boolean =>
  TYPING_TARGET_PATTERNS.every((pattern) => pattern.test(content));

const getPositiveTargetPredicateCalls = (
  file: ParsedSourceFile,
  condition: Expression
): TargetPredicateCall[] => {
  if (isParenthesizedExpression(condition)) {
    return getPositiveTargetPredicateCalls(file, condition.expression);
  }

  if (
    isBinaryExpression(condition) &&
    condition.operatorToken.kind === SyntaxKind.BarBarToken
  ) {
    return [
      ...getPositiveTargetPredicateCalls(file, condition.left),
      ...getPositiveTargetPredicateCalls(file, condition.right),
    ];
  }

  if (
    !(
      isCallExpression(condition) &&
      isIdentifier(condition.expression) &&
      condition.arguments.some((argument) =>
        TARGET_ARGUMENT_PATTERN.test(argument.getText(file.sourceFile))
      )
    )
  ) {
    return [];
  }

  return [{ call: condition, name: condition.expression.text }];
};

const rangeHasTypingTargetGuard = (
  file: ParsedSourceFile,
  start: number,
  end: number
): boolean => {
  let hasGuard = false;

  walkNodes(getRangeWalkRoot(file.sourceFile, start, end), (node) => {
    if (
      hasGuard ||
      !isIfStatement(node) ||
      node.getStart(file.sourceFile) < start ||
      node.getEnd() > end ||
      !statementExits(node.thenStatement)
    ) {
      return;
    }

    if (
      hasCompleteTypingTargetCheck(node.expression.getText(file.sourceFile))
    ) {
      hasGuard = true;
      return;
    }

    for (const { call, name } of getPositiveTargetPredicateCalls(
      file,
      node.expression
    )) {
      const predicate = resolveLocalFunction(
        file,
        name,
        call.getStart(file.sourceFile)
      );

      if (
        predicate &&
        hasCompleteTypingTargetCheck(predicate.getText(file.sourceFile))
      ) {
        hasGuard = true;
        return;
      }
    }
  });

  return hasGuard;
};

const nodeHasTypingTargetGuard = (
  file: ParsedSourceFile,
  node: Node
): boolean =>
  rangeHasTypingTargetGuard(
    file,
    node.getStart(file.sourceFile),
    node.getEnd()
  );

const sourceScopeHasTypingTargetGuard = (scope: SourceScope): boolean =>
  rangeHasTypingTargetGuard(scope.file, scope.start, scope.end);

export { nodeHasTypingTargetGuard, sourceScopeHasTypingTargetGuard };
