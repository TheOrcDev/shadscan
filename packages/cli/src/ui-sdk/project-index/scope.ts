import {
  type Expression,
  isArrowFunction,
  isCallExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isMethodDeclaration,
  isPropertyAccessExpression,
  isVariableDeclaration,
  type Node,
} from "typescript";
import type { UiSdkScope } from "./types";

const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const HOOK_NAME_PATTERN = /^use[A-Z0-9]/;
const EFFECT_HOOKS = new Set([
  "useEffect",
  "useInsertionEffect",
  "useLayoutEffect",
]);

const isFunctionOwnerNode = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

/** `useEffect` for `useEffect(...)` and `React.useEffect(...)`. */
const getCalleeName = (expression: Expression): string | null => {
  if (isIdentifier(expression)) {
    return expression.text;
  }

  return isPropertyAccessExpression(expression) ? expression.name.text : null;
};

/**
 * A function's name: its declaration name, or the variable it's assigned
 * to, looking through wrappers such as `memo(() => …)` and `forwardRef`.
 */
const getFunctionName = (fn: Node): string | null => {
  if ((isFunctionDeclaration(fn) || isFunctionExpression(fn)) && fn.name) {
    return fn.name.text;
  }

  if (isMethodDeclaration(fn) && isIdentifier(fn.name)) {
    return fn.name.text;
  }

  let current: Node = fn;

  while (current.parent && isCallExpression(current.parent)) {
    current = current.parent;
  }

  const { parent } = current;
  return parent && isVariableDeclaration(parent) && isIdentifier(parent.name)
    ? parent.name.text
    : null;
};

const getScopeKind = (owner: string | null): UiSdkScope["kind"] => {
  if (owner === null) {
    return "function";
  }

  if (HOOK_NAME_PATTERN.test(owner)) {
    return "hook";
  }

  return COMPONENT_NAME_PATTERN.test(owner) ? "component" : "function";
};

/**
 * Where `node` runs: at module scope, or inside a component, hook or other
 * function, named by the outermost named function around it.
 */
const getScope = (node: Node): UiSdkScope => {
  let hookCall: string | null = null;
  let hasOwner = false;
  let owner: string | null = null;
  let child = node;

  while (child.parent) {
    const parent = child.parent;

    if (
      hookCall === null &&
      isCallExpression(parent) &&
      parent.arguments.includes(child as Expression)
    ) {
      const callee = getCalleeName(parent.expression);
      hookCall = callee && HOOK_NAME_PATTERN.test(callee) ? callee : null;
    }

    if (isFunctionOwnerNode(parent)) {
      hasOwner = true;
      owner = getFunctionName(parent) ?? owner;
    }

    child = parent;
  }

  if (!hasOwner) {
    return { hookCall, kind: "module", owner: null };
  }

  return { hookCall, kind: getScopeKind(owner), owner };
};

/** Whether `fn` is the callback passed to `useEffect` (or a sibling hook). */
const isEffectCallback = (fn: Node): boolean => {
  const { parent } = fn;

  if (!(parent && isCallExpression(parent))) {
    return false;
  }

  const callee = getCalleeName(parent.expression);
  return (
    callee !== null && EFFECT_HOOKS.has(callee) && parent.arguments[0] === fn
  );
};

/** The nearest function around `node`, or null at module scope. */
const getEnclosingFunction = (node: Node): Node | null => {
  let current = node.parent;

  while (current) {
    if (isFunctionOwnerNode(current)) {
      return current;
    }
    current = current.parent;
  }

  return null;
};

export {
  getCalleeName,
  getEnclosingFunction,
  getScope,
  isEffectCallback,
  isFunctionOwnerNode,
};
