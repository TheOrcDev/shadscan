import {
  isExportDeclaration,
  isNamedExports,
  isStringLiteral,
  type NamedExportBindings,
  type SourceFile,
} from "typescript";

interface ReExport {
  moduleName: string;
  names: Set<string>;
}

const selectedNames = (
  clause: NamedExportBindings | undefined,
  wanted: ReadonlySet<string>
): Set<string> => {
  // `export * from` forwards every requested name. `export * as ns` does not.
  if (!clause) {
    return new Set(wanted);
  }

  if (!isNamedExports(clause)) {
    return new Set();
  }

  const names = new Set<string>();

  for (const element of clause.elements) {
    if (
      element.isTypeOnly ||
      !(wanted.has("*") || wanted.has(element.name.text))
    ) {
      continue;
    }

    names.add((element.propertyName ?? element.name).text);
  }

  return names;
};

/**
 * Value re-exports whose public name was requested. The returned `names` are
 * the names to ask of the target module (`Menu as Card` asks for `Menu`).
 */
const getLocalReExports = (
  sourceFile: SourceFile,
  wantedNames: ReadonlySet<string>
): ReExport[] => {
  const references: ReExport[] = [];

  for (const statement of sourceFile.statements) {
    if (
      !(
        isExportDeclaration(statement) &&
        !statement.isTypeOnly &&
        statement.moduleSpecifier &&
        isStringLiteral(statement.moduleSpecifier)
      )
    ) {
      continue;
    }

    const names = selectedNames(statement.exportClause, wantedNames);

    if (names.size === 0) {
      continue;
    }

    references.push({
      moduleName: statement.moduleSpecifier.text,
      names,
    });
  }

  return references;
};

export type { ReExport };
export { getLocalReExports };
