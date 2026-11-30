import {
  type BindingName,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isCaseClause,
  isDefaultClause,
  isFunctionDeclaration,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isIfStatement,
  isModuleBlock,
  isOmittedExpression,
  isPropertyAccessExpression,
  isSourceFile,
  isStringLiteral,
  isVariableStatement,
  type Node,
  type Statement,
} from "typescript";
import {
  getLineNumber,
  type ParsedSourceFile,
  parseProjectSourceFiles,
  walkNodes,
} from "../ast";
import type { AuditRule } from "../audit";
import { fail, pass } from "./rule-result";
import {
  createTypingTargetGuardContext,
  nodeHasTypingTargetGuard,
  type TypingTargetGuardContext,
} from "./typing-target-guard";

const BARE_KEY_PATTERN =
  /(?:key\.toLowerCase\(\)|key)\s*(?:===|!==)\s*["'][a-z]["']/i;
const MODIFIER_PATTERN = /(?:metaKey|ctrlKey|altKey)/;
const ABORT_SIGNAL_PATTERN = /\bsignal\s*:/;

interface GlobalKeydownListener {
  call: Node;
  handler: Node | null;
  handlerName: string | null;
  owner: Node;
  target: "document" | "window";
}

const isFunctionNode = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node);

type HandlerLookup = { found: false } | { found: true; handler: Node | null };

const NOT_FOUND: HandlerLookup = { found: false };

/**
 * Nearest enclosing function, so cleanup is matched against the effect that
 * registered the listener rather than the whole component around it.
 */
const getOwner = (file: ParsedSourceFile, ancestors: Node[]): Node =>
  ancestors.findLast((ancestor) => isFunctionNode(ancestor)) ?? file.sourceFile;

const bindingDeclaresName = (
  name: BindingName,
  handlerName: string
): boolean => {
  if (isIdentifier(name)) {
    return name.text === handlerName;
  }

  return name.elements.some(
    (element) =>
      !isOmittedExpression(element) &&
      bindingDeclaresName(element.name, handlerName)
  );
};

const lookupHandlerInStatements = (
  statements: readonly Statement[],
  handlerName: string
): HandlerLookup => {
  for (const statement of statements) {
    // Function declarations are hoisted, so their position in the scope
    // does not matter. Overload signatures without a body are skipped.
    if (
      isFunctionDeclaration(statement) &&
      statement.name?.text === handlerName &&
      statement.body
    ) {
      return { found: true, handler: statement };
    }

    if (!isVariableStatement(statement)) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (!bindingDeclaresName(declaration.name, handlerName)) {
        continue;
      }

      const { initializer } = declaration;
      const isInspectable =
        isIdentifier(declaration.name) &&
        initializer !== undefined &&
        (isArrowFunction(initializer) || isFunctionExpression(initializer));

      return { found: true, handler: isInspectable ? initializer : null };
    }
  }

  return NOT_FOUND;
};

const lookupHandlerInScope = (
  scope: Node,
  handlerName: string
): HandlerLookup => {
  if (
    isBlock(scope) ||
    isSourceFile(scope) ||
    isModuleBlock(scope) ||
    isCaseClause(scope) ||
    isDefaultClause(scope)
  ) {
    return lookupHandlerInStatements(scope.statements, handlerName);
  }

  if (
    isFunctionLike(scope) &&
    scope.parameters.some((parameter) =>
      bindingDeclaresName(parameter.name, handlerName)
    )
  ) {
    return { found: true, handler: null };
  }

  return NOT_FOUND;
};

/**
 * Resolves a handler identifier through the lexical scopes that enclose the
 * listener, innermost first. The nearest binding wins, so a parameter or a
 * non-function binding shadows an outer declaration and leaves the handler
 * uninspectable.
 */
const resolveHandler = (
  handlerName: string,
  ancestors: Node[]
): Node | null => {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const scope = ancestors[index];
    const lookup = scope ? lookupHandlerInScope(scope, handlerName) : NOT_FOUND;

    if (lookup.found) {
      return lookup.handler;
    }
  }

  return null;
};

const getGlobalKeydownListeners = (
  file: ParsedSourceFile
): GlobalKeydownListener[] => {
  const listeners: GlobalKeydownListener[] = [];

  walkNodes(file.sourceFile, (node, ancestors) => {
    if (
      !(
        isCallExpression(node) && isPropertyAccessExpression(node.expression)
      ) ||
      node.expression.name.text !== "addEventListener"
    ) {
      return;
    }

    const targetText = node.expression.expression.getText(file.sourceFile);
    const eventName = node.arguments[0];
    const handlerArgument = node.arguments[1];

    if (
      (targetText !== "document" && targetText !== "window") ||
      !eventName ||
      !isStringLiteral(eventName) ||
      eventName.text !== "keydown" ||
      !handlerArgument
    ) {
      return;
    }

    const handlerName = isIdentifier(handlerArgument)
      ? handlerArgument.text
      : null;
    let handler: Node | null = null;

    if (
      isArrowFunction(handlerArgument) ||
      isFunctionExpression(handlerArgument)
    ) {
      handler = handlerArgument;
    } else if (handlerName) {
      handler = resolveHandler(handlerName, ancestors);
    }

    listeners.push({
      call: node,
      handler,
      handlerName,
      owner: getOwner(file, ancestors),
      target: targetText,
    });
  });

  return listeners;
};

const hasMatchingCleanup = (
  file: ParsedSourceFile,
  listener: GlobalKeydownListener
): boolean => {
  if (ABORT_SIGNAL_PATTERN.test(listener.call.getText(file.sourceFile))) {
    return true;
  }

  if (!listener.handlerName) {
    return false;
  }

  const ownerText = listener.owner.getText(file.sourceFile);
  const escapedHandlerName = listener.handlerName.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&"
  );
  const cleanupPattern = new RegExp(
    `${listener.target}\\.removeEventListener\\(\\s*["']keydown["']\\s*,\\s*${escapedHandlerName}\\b`
  );

  return cleanupPattern.test(ownerText);
};

const getUnsafeBareKey = (
  file: ParsedSourceFile,
  handler: Node,
  guardContext: TypingTargetGuardContext
): Node | null => {
  const handlerText = handler.getText(file.sourceFile);

  if (nodeHasTypingTargetGuard(file, handler, guardContext)) {
    return null;
  }

  let unsafeCondition: Node | null = null;

  walkNodes(handler, (node) => {
    if (unsafeCondition || !isIfStatement(node)) {
      return;
    }

    const condition = node.expression.getText(file.sourceFile);

    if (BARE_KEY_PATTERN.test(condition) && !MODIFIER_PATTERN.test(condition)) {
      unsafeCondition = node.expression;
    }
  });

  if (unsafeCondition) {
    return unsafeCondition;
  }

  return BARE_KEY_PATTERN.test(handlerText) &&
    !MODIFIER_PATTERN.test(handlerText)
    ? handler
    : null;
};

const globalHotkeysAreSafeRule: AuditRule = {
  adapters: ["core"],
  category: "interaction",
  confidence: "medium",
  description:
    "Checks global keyboard listeners for cleanup and typing-target guards.",
  id: "global-hotkeys-are-safe",
  maxScore: 3,
  run: async ({ filesystemRoot, project }) => {
    const files = await parseProjectSourceFiles(project);
    const guardContext = await createTypingTargetGuardContext(
      project,
      filesystemRoot,
      files
    );

    for (const file of files) {
      const listeners = getGlobalKeydownListeners(file);

      for (const listener of listeners) {
        if (!hasMatchingCleanup(file, listener)) {
          return fail(
            "Global keydown listener has no matching cleanup.",
            "Remove the keydown listener with the same target and handler, or register it with an AbortSignal.",
            {
              filePath: file.filePath,
              line: getLineNumber(file, listener.call),
            }
          );
        }

        if (!listener.handler) {
          return fail(
            "Global keydown listener uses a handler that could not be inspected.",
            "Use a local named or inline handler so shortcut safety can be verified.",
            {
              filePath: file.filePath,
              line: getLineNumber(file, listener.call),
            }
          );
        }

        const unsafeBareKey = getUnsafeBareKey(
          file,
          listener.handler,
          guardContext
        );

        if (unsafeBareKey) {
          return fail(
            "Bare-key global shortcut can fire while the user is typing.",
            "Ignore input, textarea, select, and contenteditable targets before handling bare-key shortcuts.",
            {
              filePath: file.filePath,
              line: getLineNumber(file, unsafeBareKey),
            }
          );
        }
      }
    }

    return pass("No unsafe global keyboard listeners were found.");
  },
  severity: "warning",
  title: "global keyboard shortcuts are safe",
};

export { globalHotkeysAreSafeRule };
