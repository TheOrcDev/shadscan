import {
  canHaveModifiers,
  type ExportDeclaration,
  getModifiers,
  isClassDeclaration,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isNamedExports,
  isStringLiteral,
  isVariableStatement,
  type Node,
  type SourceFile,
  type Statement,
  SyntaxKind,
} from "typescript";
import { walkNodes } from "../ast";

interface ReExport {
  line: number;
  moduleName: string;
  names: Set<string>;
}

interface ExplicitReExport {
  importedName: string;
  line: number;
  moduleName: string;
}

interface ReachableExport {
  names: ReadonlySet<string>;
  nodes: readonly Node[];
}

const hasModifier = (node: Node, kind: SyntaxKind): boolean =>
  canHaveModifiers(node) &&
  (getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);

const statementLine = (sourceFile: SourceFile, node: Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const wantsPublicName = (
  wantedNames: ReadonlySet<string>,
  publicName: string
): boolean => {
  if (publicName === "default") {
    return wantedNames.has("default");
  }

  return wantedNames.has("*") || wantedNames.has(publicName);
};

/**
 * Value re-exports whose public name was requested. The returned `names` are
 * the names to ask of the target module (`Menu as Card` asks for `Menu`).
 * `export *` does not forward `default` or a name bound by an explicit
 * re-export. `export * as ns` is not a component export.
 */
const noteModuleReExport = (
  statement: ExportDeclaration,
  sourceFile: SourceFile,
  explicit: Map<string, ExplicitReExport>,
  stars: Array<{ line: number; moduleName: string }>
): void => {
  if (
    !(
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      isStringLiteral(statement.moduleSpecifier)
    )
  ) {
    return;
  }

  const line = statementLine(sourceFile, statement);
  const moduleName = statement.moduleSpecifier.text;
  const clause = statement.exportClause;

  if (!clause) {
    stars.push({ line, moduleName });
    return;
  }

  if (!isNamedExports(clause)) {
    return;
  }

  for (const element of clause.elements) {
    if (element.isTypeOnly || explicit.has(element.name.text)) {
      continue;
    }

    explicit.set(element.name.text, {
      importedName: (element.propertyName ?? element.name).text,
      line,
      moduleName,
    });
  }
};

const combineReExports = (
  explicit: ReadonlyMap<string, ExplicitReExport>,
  stars: ReadonlyArray<{ line: number; moduleName: string }>,
  wantedNames: ReadonlySet<string>
): ReExport[] => {
  const grouped = new Map<string, ReExport>();
  const add = (moduleName: string, line: number, importedName: string) => {
    const group = grouped.get(moduleName) ?? {
      line,
      moduleName,
      names: new Set<string>(),
    };
    group.names.add(importedName);
    grouped.set(moduleName, group);
  };

  for (const [publicName, target] of explicit) {
    if (wantsPublicName(wantedNames, publicName)) {
      add(target.moduleName, target.line, target.importedName);
    }
  }

  const forwarded = new Set<string>();

  for (const name of wantedNames) {
    if (name === "default" || (name !== "*" && explicit.has(name))) {
      continue;
    }

    forwarded.add(name);
  }

  if (forwarded.size === 0) {
    return [...grouped.values()];
  }

  for (const star of stars) {
    for (const name of forwarded) {
      add(star.moduleName, star.line, name);
    }
  }

  return [...grouped.values()];
};

const getLocalReExports = (
  sourceFile: SourceFile,
  wantedNames: ReadonlySet<string>
): ReExport[] => {
  const explicit = new Map<string, ExplicitReExport>();
  const stars: Array<{ line: number; moduleName: string }> = [];

  for (const statement of sourceFile.statements) {
    if (!isExportDeclaration(statement)) {
      continue;
    }

    noteModuleReExport(statement, sourceFile, explicit, stars);
  }

  return combineReExports(explicit, stars, wantedNames);
};

const collectLocalBindings = (sourceFile: SourceFile): Map<string, Node> => {
  const bindings = new Map<string, Node>();

  for (const statement of sourceFile.statements) {
    if (
      (isFunctionDeclaration(statement) || isClassDeclaration(statement)) &&
      statement.name
    ) {
      bindings.set(statement.name.text, statement);
    }

    if (!isVariableStatement(statement)) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (isIdentifier(declaration.name)) {
        bindings.set(declaration.name.text, declaration);
      }
    }
  }

  return bindings;
};

const seedName = (seeds: Set<string>, name: string | undefined): void => {
  if (name) {
    seeds.add(name);
  }
};

const noteExportedValue = (
  statement: Statement,
  wantedNames: ReadonlySet<string>,
  seeds: Set<string>,
  roots: Node[]
): void => {
  if (
    (isFunctionDeclaration(statement) || isClassDeclaration(statement)) &&
    hasModifier(statement, SyntaxKind.ExportKeyword)
  ) {
    if (
      hasModifier(statement, SyntaxKind.DefaultKeyword) &&
      wantedNames.has("default")
    ) {
      seedName(seeds, statement.name?.text);
      roots.push(statement);
    }

    if (statement.name && wantedNames.has(statement.name.text)) {
      seedName(seeds, statement.name.text);
      roots.push(statement);
    }
  }

  if (
    isVariableStatement(statement) &&
    hasModifier(statement, SyntaxKind.ExportKeyword)
  ) {
    for (const declaration of statement.declarationList.declarations) {
      if (
        isIdentifier(declaration.name) &&
        wantedNames.has(declaration.name.text)
      ) {
        seedName(seeds, declaration.name.text);
        roots.push(declaration);
      }
    }
  }
};

const noteExportList = (
  statement: Statement,
  wantedNames: ReadonlySet<string>,
  seeds: Set<string>,
  roots: Node[]
): void => {
  if (
    isExportDeclaration(statement) &&
    !statement.isTypeOnly &&
    !statement.moduleSpecifier &&
    statement.exportClause &&
    isNamedExports(statement.exportClause)
  ) {
    for (const element of statement.exportClause.elements) {
      if (
        element.isTypeOnly ||
        !wantsPublicName(wantedNames, element.name.text)
      ) {
        continue;
      }

      seedName(seeds, (element.propertyName ?? element.name).text);
    }
  }

  if (
    !(
      isExportAssignment(statement) &&
      !statement.isExportEquals &&
      wantedNames.has("default")
    )
  ) {
    return;
  }

  if (isIdentifier(statement.expression)) {
    seedName(seeds, statement.expression.text);
    return;
  }

  roots.push(statement.expression);
};

const collectExportRoots = (
  sourceFile: SourceFile,
  wantedNames: ReadonlySet<string>,
  bindings: ReadonlyMap<string, Node>
): { roots: Node[]; seeds: Set<string> } => {
  const seeds = new Set<string>();
  const roots: Node[] = [];

  for (const statement of sourceFile.statements) {
    noteExportedValue(statement, wantedNames, seeds, roots);
    noteExportList(statement, wantedNames, seeds, roots);
  }

  for (const name of seeds) {
    const binding = bindings.get(name);

    if (binding) {
      roots.push(binding);
    }
  }

  return { roots, seeds };
};

/**
 * Local names and declaration nodes reachable from the requested value
 * exports. `null` means every export (`*`), so callers scan the whole file.
 * One local-helper hop is included: a selected component that renders a
 * sibling function pulls that function in. Deeper patterns than top-level
 * bindings stay out.
 */
const getReachableExport = (
  sourceFile: SourceFile,
  wantedNames: ReadonlySet<string>
): ReachableExport | null => {
  if (wantedNames.has("*")) {
    return null;
  }

  const bindings = collectLocalBindings(sourceFile);
  const { roots, seeds } = collectExportRoots(
    sourceFile,
    wantedNames,
    bindings
  );
  const names = new Set<string>(seeds);
  const nodes: Node[] = [];
  const seenNodes = new Set<Node>();
  const pending = [...roots];

  while (pending.length > 0) {
    const node = pending.pop() as Node;

    if (seenNodes.has(node)) {
      continue;
    }

    seenNodes.add(node);
    nodes.push(node);
    walkNodes(node, (child) => {
      if (!isIdentifier(child) || names.has(child.text)) {
        return;
      }

      names.add(child.text);
      const binding = bindings.get(child.text);

      if (binding) {
        pending.push(binding);
      }
    });
  }

  return { names, nodes };
};

export type { ReachableExport, ReExport };
export { getLocalReExports, getReachableExport };
