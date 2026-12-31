import {
  isArrowFunction,
  isCallExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isMethodDeclaration,
  isPropertyAccessExpression,
  type Node,
} from "typescript";

const ROW_METHODS = new Set(["flatMap", "map"]);

const isFunctionNode = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

/**
 * The nearest callback passed to `.map` or `.flatMap` around a node, which
 * renders it once per row, or `null`.
 */
const getRowCallback = (node: Node): Node | null => {
  for (let current = node.parent; current; current = current.parent) {
    const call = current.parent;

    if (
      isFunctionNode(current) &&
      call &&
      isCallExpression(call) &&
      isPropertyAccessExpression(call.expression) &&
      ROW_METHODS.has(call.expression.name.text)
    ) {
      return current;
    }
  }

  return null;
};

/** Whether `inner` sits inside `outer`'s source range. */
const isWithin = (inner: Node, outer: Node): boolean =>
  inner.getSourceFile() === outer.getSourceFile() &&
  inner.pos >= outer.pos &&
  inner.end <= outer.end;

export { getRowCallback, isFunctionNode, isWithin };
