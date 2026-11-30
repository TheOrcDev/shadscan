import path from "node:path";
import {
  type CallExpression,
  canHaveModifiers,
  type ExportDeclaration,
  type ExportSpecifier,
  type Expression,
  getModifiers,
  isArrowFunction,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isIfStatement,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isParenthesizedExpression,
  isReturnStatement,
  isStringLiteral,
  isThrowStatement,
  isVariableStatement,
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
import type { ProjectDiscovery } from "../discovery";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";

const TYPING_TARGET_PATTERNS = [
  /(?:\bINPUT\b|HTMLInputElement|(?:closest|matches)\s*\([^)]*\binput\b)/i,
  /(?:\bTEXTAREA\b|HTMLTextAreaElement|(?:closest|matches)\s*\([^)]*\btextarea\b)/i,
  /(?:\bSELECT\b|HTMLSelectElement|(?:closest|matches)\s*\([^)]*\bselect\b)/i,
  /(?:isContentEditable|contenteditable)/i,
] as const;
const ACTIVE_ELEMENT_PATTERN = /\bactiveElement\b/;
const FOCUSED_SUBJECT_PATTERN = /\b(?:target|activeElement)\b/;
const MAX_RE_EXPORT_DEPTH = 4;

interface TargetPredicateCall {
  call: CallExpression;
  name: string;
}

interface ResolvedPredicate {
  file: ParsedSourceFile;
  node: Node;
}

interface ModuleBinding {
  importedName: string;
  moduleName: string;
}

/**
 * Project files and module resolution used to follow a predicate imported
 * from another project file. Without it only same-file predicates resolve.
 */
interface TypingTargetGuardContext {
  filesByPath: Map<string, ParsedSourceFile>;
  /** Memoized module resolution, keyed by containing file and specifier. */
  moduleFiles: Map<string, ParsedSourceFile | null>;
  project: ProjectDiscovery;
  resolver: ProjectModuleResolver;
}

const isFunctionNode = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node);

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

const hasModifier = (node: Node, kind: SyntaxKind): boolean =>
  Boolean(
    canHaveModifiers(node) &&
      getModifiers(node)?.some((modifier) => modifier.kind === kind)
  );

const getImportedBinding = (
  file: ParsedSourceFile,
  localName: string
): ModuleBinding | null => {
  for (const statement of file.sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier) &&
        statement.importClause
      ) ||
      statement.importClause.isTypeOnly
    ) {
      continue;
    }

    const { name, namedBindings } = statement.importClause;
    const moduleName = statement.moduleSpecifier.text;

    if (name?.text === localName) {
      return { importedName: "default", moduleName };
    }

    if (!(namedBindings && isNamedImports(namedBindings))) {
      continue;
    }

    for (const element of namedBindings.elements) {
      if (element.name.text === localName && !element.isTypeOnly) {
        return {
          importedName: element.propertyName?.text ?? element.name.text,
          moduleName,
        };
      }
    }
  }

  return null;
};

const getTopLevelFunction = (
  file: ParsedSourceFile,
  name: string,
  requireExport: boolean
): Node | null => {
  for (const statement of file.sourceFile.statements) {
    if (
      isFunctionDeclaration(statement) &&
      statement.body &&
      (name === "default"
        ? hasModifier(statement, SyntaxKind.DefaultKeyword)
        : statement.name?.text === name) &&
      (!requireExport || hasModifier(statement, SyntaxKind.ExportKeyword))
    ) {
      return statement;
    }

    if (
      !isVariableStatement(statement) ||
      (requireExport && !hasModifier(statement, SyntaxKind.ExportKeyword))
    ) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (
        isIdentifier(declaration.name) &&
        declaration.name.text === name &&
        declaration.initializer &&
        isFunctionNode(declaration.initializer)
      ) {
        return declaration.initializer;
      }
    }
  }

  return null;
};

/**
 * A function the module itself exports under `exportedName`, including
 * `export default name;` for a top-level function binding.
 */
const getDirectlyExportedFunction = (
  file: ParsedSourceFile,
  exportedName: string
): Node | null => {
  const declared = getTopLevelFunction(file, exportedName, true);

  if (declared || exportedName !== "default") {
    return declared;
  }

  for (const statement of file.sourceFile.statements) {
    if (
      isExportAssignment(statement) &&
      !statement.isExportEquals &&
      isIdentifier(statement.expression)
    ) {
      return getTopLevelFunction(file, statement.expression.text, false);
    }
  }

  return null;
};

const resolveModuleFile = (
  context: TypingTargetGuardContext,
  containingFile: ParsedSourceFile,
  moduleName: string
): ParsedSourceFile | null => {
  const cacheKey = `${containingFile.filePath}\0${moduleName}`;
  const cached = context.moduleFiles.get(cacheKey);

  if (cached !== undefined) {
    return cached;
  }

  const resolvedPath = resolveProjectModulePath({
    containingFile: containingFile.filePath,
    hasCandidate: (candidate) => context.filesByPath.has(candidate),
    moduleName,
    project: context.project,
    resolver: context.resolver,
  });
  const resolved = resolvedPath
    ? (context.filesByPath.get(resolvedPath) ?? null)
    : null;

  context.moduleFiles.set(cacheKey, resolved);
  return resolved;
};

const getReExportTarget = (
  context: TypingTargetGuardContext,
  file: ParsedSourceFile,
  statement: ExportDeclaration
): ParsedSourceFile | null =>
  statement.moduleSpecifier && isStringLiteral(statement.moduleSpecifier)
    ? resolveModuleFile(context, file, statement.moduleSpecifier.text)
    : null;

const findExportSpecifier = (
  statement: ExportDeclaration,
  exportedName: string
): ExportSpecifier | undefined =>
  statement.exportClause && isNamedExports(statement.exportClause)
    ? statement.exportClause.elements.find(
        (element) => element.name.text === exportedName && !element.isTypeOnly
      )
    : undefined;

/**
 * Finds the function a module exports under `exportedName`: a directly
 * exported declaration, an `export { name }` list, or a re-export from
 * another project file, followed at most MAX_RE_EXPORT_DEPTH hops. Each
 * module and name pair is visited once per lookup, so cyclic or meshed
 * barrels stay linear in the number of re-export edges.
 */
const resolveExportedFunction = (
  context: TypingTargetGuardContext,
  file: ParsedSourceFile,
  exportedName: string,
  depth: number,
  visited: Set<string>
): ResolvedPredicate | null => {
  const visitKey = `${path.resolve(file.filePath)}#${exportedName}`;

  if (visited.has(visitKey)) {
    return null;
  }

  visited.add(visitKey);
  const direct = getDirectlyExportedFunction(file, exportedName);

  if (direct) {
    return { file, node: direct };
  }

  if (depth >= MAX_RE_EXPORT_DEPTH) {
    return null;
  }

  const exportDeclarations = file.sourceFile.statements.filter(
    (statement): statement is ExportDeclaration =>
      isExportDeclaration(statement) && !statement.isTypeOnly
  );

  for (const statement of exportDeclarations) {
    const specifier = findExportSpecifier(statement, exportedName);

    if (!specifier) {
      continue;
    }

    const sourceName = specifier.propertyName?.text ?? specifier.name.text;

    if (!statement.moduleSpecifier) {
      const local = getTopLevelFunction(file, sourceName, false);
      return local ? { file, node: local } : null;
    }

    const target = getReExportTarget(context, file, statement);
    return target
      ? resolveExportedFunction(context, target, sourceName, depth + 1, visited)
      : null;
  }

  return resolveThroughExportStars(
    context,
    file,
    exportDeclarations,
    exportedName,
    depth,
    visited
  );
};

const resolveThroughExportStars = (
  context: TypingTargetGuardContext,
  file: ParsedSourceFile,
  exportDeclarations: readonly ExportDeclaration[],
  exportedName: string,
  depth: number,
  visited: Set<string>
): ResolvedPredicate | null => {
  // `export * from "./module"` never re-exports a default binding.
  if (exportedName === "default") {
    return null;
  }

  for (const statement of exportDeclarations) {
    const target = statement.exportClause
      ? null
      : getReExportTarget(context, file, statement);
    const resolved = target
      ? resolveExportedFunction(
          context,
          target,
          exportedName,
          depth + 1,
          visited
        )
      : null;

    if (resolved) {
      return resolved;
    }
  }

  return null;
};

const resolveImportedPredicate = (
  file: ParsedSourceFile,
  name: string,
  context: TypingTargetGuardContext
): ResolvedPredicate | null => {
  const binding = getImportedBinding(file, name);
  const moduleFile = binding
    ? resolveModuleFile(context, file, binding.moduleName)
    : null;

  return binding && moduleFile
    ? resolveExportedFunction(
        context,
        moduleFile,
        binding.importedName,
        0,
        new Set()
      )
    : null;
};

const resolvePredicate = (
  file: ParsedSourceFile,
  name: string,
  referencePosition: number,
  context: TypingTargetGuardContext | undefined
): ResolvedPredicate | null => {
  const local = resolveLocalFunction(file, name, referencePosition);

  if (local) {
    return { file, node: local };
  }

  return context ? resolveImportedPredicate(file, name, context) : null;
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

/**
 * A predicate guards typing targets when its body checks every typing-target
 * kind and is about the focused element: a zero-argument predicate must read
 * `activeElement`, and a predicate given arguments must receive or read an
 * event `target` (or `activeElement`). A body that merely mentions the kinds,
 * such as a page-wide `querySelectorAll`, does not count.
 */
const predicateGuardsTypingTarget = (
  file: ParsedSourceFile,
  call: CallExpression,
  predicate: ResolvedPredicate
): boolean => {
  const predicateText = predicate.node.getText(predicate.file.sourceFile);

  if (!hasCompleteTypingTargetCheck(predicateText)) {
    return false;
  }

  if (call.arguments.length === 0) {
    return ACTIVE_ELEMENT_PATTERN.test(predicateText);
  }

  return (
    FOCUSED_SUBJECT_PATTERN.test(predicateText) ||
    call.arguments.some((argument) =>
      FOCUSED_SUBJECT_PATTERN.test(argument.getText(file.sourceFile))
    )
  );
};

const getPositiveTargetPredicateCalls = (
  condition: Expression
): TargetPredicateCall[] => {
  if (isParenthesizedExpression(condition)) {
    return getPositiveTargetPredicateCalls(condition.expression);
  }

  if (
    isBinaryExpression(condition) &&
    condition.operatorToken.kind === SyntaxKind.BarBarToken
  ) {
    return [
      ...getPositiveTargetPredicateCalls(condition.left),
      ...getPositiveTargetPredicateCalls(condition.right),
    ];
  }

  // The callee body is the evidence, so the call is followed whatever its
  // arguments are named: `isEditable(event)` can inspect `event.target`.
  // predicateGuardsTypingTarget decides whether the body qualifies.
  if (!(isCallExpression(condition) && isIdentifier(condition.expression))) {
    return [];
  }

  return [{ call: condition, name: condition.expression.text }];
};

const rangeHasTypingTargetGuard = (
  file: ParsedSourceFile,
  start: number,
  end: number,
  context: TypingTargetGuardContext | undefined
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
      node.expression
    )) {
      const predicate = resolvePredicate(
        file,
        name,
        call.getStart(file.sourceFile),
        context
      );

      if (predicate && predicateGuardsTypingTarget(file, call, predicate)) {
        hasGuard = true;
        return;
      }
    }
  });

  return hasGuard;
};

const nodeHasTypingTargetGuard = (
  file: ParsedSourceFile,
  node: Node,
  context?: TypingTargetGuardContext
): boolean =>
  rangeHasTypingTargetGuard(
    file,
    node.getStart(file.sourceFile),
    node.getEnd(),
    context
  );

const sourceScopeHasTypingTargetGuard = (
  scope: SourceScope,
  context?: TypingTargetGuardContext
): boolean =>
  rangeHasTypingTargetGuard(scope.file, scope.start, scope.end, context);

const createTypingTargetGuardContext = async (
  project: ProjectDiscovery,
  filesystemRoot: string,
  files: readonly ParsedSourceFile[]
): Promise<TypingTargetGuardContext> => ({
  filesByPath: new Map(
    files.map((file) => [path.resolve(file.filePath), file])
  ),
  moduleFiles: new Map(),
  project,
  resolver: await getProjectModuleResolver(project, filesystemRoot),
});

export type { TypingTargetGuardContext };
export {
  createTypingTargetGuardContext,
  nodeHasTypingTargetGuard,
  sourceScopeHasTypingTargetGuard,
};
