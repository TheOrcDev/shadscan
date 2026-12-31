import {
  type BinaryExpression,
  type CallExpression,
  type Expression,
  isBinaryExpression,
  isCallExpression,
  isElementAccessExpression,
  isExportSpecifier,
  isIdentifier,
  isImportClause,
  isImportSpecifier,
  isNamespaceImport,
  isPropertyAccessExpression,
  isStringLiteral,
  type Node,
  SyntaxKind,
} from "typescript";
import { walkNodes } from "../../ast";
import { type IndexedFile, isUiSdkSpecifier } from "./files";
import { getGlobalTarget } from "./guards";
import { unwrapExpression } from "./syntax";

const TRACKED_CALLS = [
  "createAgent",
  "createParts",
  "definePrimitive",
  "registerTools",
] as const;

type TrackedCall = (typeof TRACKED_CALLS)[number];

/** A name imported from a `@ui-sdk/*` module. */
interface UiSdkReference {
  readonly exportName: string;
  readonly specifier: string;
}

interface UiSdkCall {
  readonly call: CallExpression;
  readonly specifier: string;
}

interface FileCallScan {
  readonly agentToolsUses: { node: Expression; specifier: string }[];
  readonly calls: Record<TrackedCall, UiSdkCall[]>;
  /** `import("…")` calls with a literal specifier. */
  readonly dynamicImports: CallExpression[];
  /** `Object.assign(window, …)` calls and `window.x = …` assignments. */
  readonly exposures: (BinaryExpression | CallExpression)[];
}

const TRACKED_CALL_NAMES: ReadonlySet<string> = new Set(TRACKED_CALLS);

/**
 * What a reference names when it's imported from `@ui-sdk/*`: a named import
 * (`createAgent`), or a member of a namespace or default import
 * (`Agent.createAgent`).
 */
const resolveUiSdkReference = (
  file: IndexedFile,
  expression: Expression
): UiSdkReference | null => {
  const unwrapped = unwrapExpression(expression);

  if (isIdentifier(unwrapped)) {
    const binding = file.importsByLocal.get(unwrapped.text);
    return binding?.kind === "named" &&
      binding.importedName &&
      isUiSdkSpecifier(binding.specifier)
      ? { exportName: binding.importedName, specifier: binding.specifier }
      : null;
  }

  if (
    isPropertyAccessExpression(unwrapped) &&
    isIdentifier(unwrapped.expression)
  ) {
    const binding = file.importsByLocal.get(unwrapped.expression.text);
    return (binding?.kind === "namespace" || binding?.kind === "default") &&
      isUiSdkSpecifier(binding.specifier)
      ? { exportName: unwrapped.name.text, specifier: binding.specifier }
      : null;
  }

  return null;
};

const isDeclarationName = (node: Node): boolean => {
  const { parent } = node;
  return (
    isImportSpecifier(parent) ||
    isImportClause(parent) ||
    isNamespaceImport(parent) ||
    isExportSpecifier(parent) ||
    (isPropertyAccessExpression(parent) && parent.name === node)
  );
};

const isExposureCall = (node: CallExpression): boolean => {
  const callee = unwrapExpression(node.expression);
  const target = node.arguments[0];

  return (
    isPropertyAccessExpression(callee) &&
    isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    callee.name.text === "assign" &&
    target !== undefined &&
    getGlobalTarget(target) !== null
  );
};

const isExposureAssignment = (node: BinaryExpression): boolean => {
  if (node.operatorToken.kind !== SyntaxKind.EqualsToken) {
    return false;
  }

  const left = unwrapExpression(node.left);
  return (
    (isPropertyAccessExpression(left) || isElementAccessExpression(left)) &&
    getGlobalTarget(left.expression) !== null
  );
};

const isDynamicImport = (node: CallExpression): boolean => {
  const [specifier] = node.arguments;
  return (
    node.expression.kind === SyntaxKind.ImportKeyword &&
    specifier !== undefined &&
    isStringLiteral(specifier)
  );
};

const hasAgentToolsBinding = (file: IndexedFile): boolean =>
  file.imports.some(
    (fileImport) =>
      isUiSdkSpecifier(fileImport.specifier) &&
      (fileImport.importedName === "agentTools" ||
        fileImport.kind === "namespace" ||
        fileImport.kind === "default")
  );

const visitCall = (
  file: IndexedFile,
  node: CallExpression,
  scan: FileCallScan
): void => {
  if (isDynamicImport(node)) {
    scan.dynamicImports.push(node);
    return;
  }

  if (isExposureCall(node)) {
    scan.exposures.push(node);
  }

  const reference = resolveUiSdkReference(file, node.expression);

  if (reference && TRACKED_CALL_NAMES.has(reference.exportName)) {
    scan.calls[reference.exportName as TrackedCall].push({
      call: node,
      specifier: reference.specifier,
    });
  }
};

const visitAgentToolsReference = (
  file: IndexedFile,
  node: Node,
  scan: FileCallScan
): void => {
  if (!(isIdentifier(node) || isPropertyAccessExpression(node))) {
    return;
  }

  if (isIdentifier(node) && isDeclarationName(node)) {
    return;
  }

  const reference = resolveUiSdkReference(file, node);

  if (reference?.exportName === "agentTools") {
    scan.agentToolsUses.push({ node, specifier: reference.specifier });
  }
};

/**
 * One walk over a file, collecting the calls and references the index
 * reads: the four tracked UI SDK calls, `agentTools` uses, dynamic imports
 * and global assignments.
 */
const scanFileCalls = (file: IndexedFile): FileCallScan => {
  const scan: FileCallScan = {
    agentToolsUses: [],
    calls: {
      createAgent: [],
      createParts: [],
      definePrimitive: [],
      registerTools: [],
    },
    dynamicImports: [],
    exposures: [],
  };
  const trackAgentTools = hasAgentToolsBinding(file);

  walkNodes(file.sourceFile, (node) => {
    if (isCallExpression(node)) {
      visitCall(file, node, scan);
    } else if (isBinaryExpression(node) && isExposureAssignment(node)) {
      scan.exposures.push(node);
    }

    if (trackAgentTools) {
      visitAgentToolsReference(file, node, scan);
    }
  });

  return scan;
};

export type { FileCallScan, UiSdkCall, UiSdkReference };
export { resolveUiSdkReference, scanFileCalls };
