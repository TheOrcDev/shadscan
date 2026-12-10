import path from "node:path";
import {
  type BindingName,
  isArrayBindingPattern,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedExports,
  isNamedImports,
  isNamespaceExport,
  isNamespaceImport,
  isObjectBindingPattern,
  isStringLiteral,
  isVariableStatement,
  type Node,
  type SourceFile,
  type Statement,
  SyntaxKind,
} from "typescript";
import type { ParsedSourceFile } from "../../ast";
import { compareCodeUnits } from "../../deterministic-order";
import { toProjectPath } from "./paths";
import { hasUseClientDirective } from "./syntax";

const UI_SDK_SPECIFIER_PREFIX = "@ui-sdk/";

interface FileImport {
  /** `default` for a default import, `null` for namespace and side-effect. */
  readonly importedName: string | null;
  readonly kind: "default" | "named" | "namespace" | "side-effect";
  readonly localName: string | null;
  readonly node: Node;
  readonly specifier: string;
  readonly typeOnly: boolean;
}

interface FileReExport {
  /** The exported name; `null` for `export *`. */
  readonly exportName: string | null;
  /** The name read from the module; `null` for `export *` and `export * as`. */
  readonly importedName: string | null;
  readonly kind: "all" | "named" | "namespace";
  readonly node: Node;
  readonly specifier: string;
  readonly typeOnly: boolean;
}

/** One parsed source file, with its module bindings read once. */
interface IndexedFile {
  readonly absolutePath: string;
  readonly imports: readonly FileImport[];
  readonly importsByLocal: ReadonlyMap<string, FileImport>;
  /** Each local binding the module exports, mapped to its export names. */
  readonly localExports: ReadonlyMap<string, readonly string[]>;
  readonly mentionsUiSdk: boolean;
  readonly parsed: ParsedSourceFile;
  /** Project-relative POSIX path. */
  readonly path: string;
  readonly reExports: readonly FileReExport[];
  readonly sourceFile: SourceFile;
  readonly useClient: boolean;
}

const isUiSdkSpecifier = (specifier: string): boolean =>
  specifier.startsWith(UI_SDK_SPECIFIER_PREFIX);

/** `@ui-sdk/react` for `@ui-sdk/react/dialog`. */
const getUiSdkPackageName = (specifier: string): string =>
  specifier.split("/").slice(0, 2).join("/");

const hasModifier = (statement: Statement, kind: SyntaxKind): boolean =>
  "modifiers" in statement &&
  Array.isArray(statement.modifiers) &&
  statement.modifiers.some(
    (modifier: { kind: SyntaxKind }) => modifier.kind === kind
  );

const collectBindingNames = (name: BindingName, names: string[]): void => {
  if (isIdentifier(name)) {
    names.push(name.text);
    return;
  }

  if (isObjectBindingPattern(name) || isArrayBindingPattern(name)) {
    for (const element of name.elements) {
      if ("name" in element) {
        collectBindingNames(element.name, names);
      }
    }
  }
};

const addLocalExport = (
  exports: Map<string, string[]>,
  localName: string,
  exportName: string
): void => {
  const names = exports.get(localName) ?? [];
  names.push(exportName);
  exports.set(localName, names);
};

const readImportDeclaration = (
  statement: Statement,
  imports: FileImport[]
): void => {
  if (
    !(
      isImportDeclaration(statement) &&
      isStringLiteral(statement.moduleSpecifier)
    )
  ) {
    return;
  }

  const specifier = statement.moduleSpecifier.text;
  const clause = statement.importClause;

  if (!clause) {
    imports.push({
      importedName: null,
      kind: "side-effect",
      localName: null,
      node: statement,
      specifier,
      typeOnly: false,
    });
    return;
  }

  const clauseTypeOnly = clause.isTypeOnly;

  if (clause.name) {
    imports.push({
      importedName: "default",
      kind: "default",
      localName: clause.name.text,
      node: clause.name,
      specifier,
      typeOnly: clauseTypeOnly,
    });
  }

  const bindings = clause.namedBindings;

  if (bindings && isNamespaceImport(bindings)) {
    imports.push({
      importedName: null,
      kind: "namespace",
      localName: bindings.name.text,
      node: bindings,
      specifier,
      typeOnly: clauseTypeOnly,
    });
  } else if (bindings && isNamedImports(bindings)) {
    for (const element of bindings.elements) {
      imports.push({
        importedName: (element.propertyName ?? element.name).text,
        kind: "named",
        localName: element.name.text,
        node: element,
        specifier,
        typeOnly: clauseTypeOnly || element.isTypeOnly,
      });
    }
  }
};

const readExportDeclaration = (
  statement: Statement,
  reExports: FileReExport[],
  localExports: Map<string, string[]>
): void => {
  if (!isExportDeclaration(statement)) {
    return;
  }

  const specifier =
    statement.moduleSpecifier && isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : null;
  const clause = statement.exportClause;

  if (specifier === null) {
    if (clause && isNamedExports(clause)) {
      for (const element of clause.elements) {
        addLocalExport(
          localExports,
          (element.propertyName ?? element.name).text,
          element.name.text
        );
      }
    }
    return;
  }

  if (!clause) {
    reExports.push({
      exportName: null,
      importedName: null,
      kind: "all",
      node: statement,
      specifier,
      typeOnly: statement.isTypeOnly,
    });
    return;
  }

  if (isNamespaceExport(clause)) {
    reExports.push({
      exportName: clause.name.text,
      importedName: null,
      kind: "namespace",
      node: clause,
      specifier,
      typeOnly: statement.isTypeOnly,
    });
    return;
  }

  for (const element of clause.elements) {
    reExports.push({
      exportName: element.name.text,
      importedName: (element.propertyName ?? element.name).text,
      kind: "named",
      node: element,
      specifier,
      typeOnly: statement.isTypeOnly || element.isTypeOnly,
    });
  }
};

const readExportedDeclaration = (
  statement: Statement,
  localExports: Map<string, string[]>
): void => {
  if (isExportAssignment(statement)) {
    if (!statement.isExportEquals && isIdentifier(statement.expression)) {
      addLocalExport(localExports, statement.expression.text, "default");
    }
    return;
  }

  if (!hasModifier(statement, SyntaxKind.ExportKeyword)) {
    return;
  }

  if (isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      const names: string[] = [];
      collectBindingNames(declaration.name, names);
      for (const name of names) {
        addLocalExport(localExports, name, name);
      }
    }
    return;
  }

  if (isFunctionDeclaration(statement) && statement.name) {
    const isDefault = hasModifier(statement, SyntaxKind.DefaultKeyword);
    addLocalExport(
      localExports,
      statement.name.text,
      isDefault ? "default" : statement.name.text
    );
  }
};

const createIndexedFile = (
  rootDir: string,
  parsed: ParsedSourceFile
): IndexedFile => {
  const imports: FileImport[] = [];
  const reExports: FileReExport[] = [];
  const localExports = new Map<string, string[]>();
  const { sourceFile } = parsed;

  for (const statement of sourceFile.statements) {
    readImportDeclaration(statement, imports);
    readExportDeclaration(statement, reExports, localExports);
    readExportedDeclaration(statement, localExports);
  }

  const importsByLocal = new Map<string, FileImport>();
  for (const fileImport of imports) {
    if (fileImport.localName) {
      importsByLocal.set(fileImport.localName, fileImport);
    }
  }

  const absolutePath = path.resolve(parsed.filePath);

  return {
    absolutePath,
    imports,
    importsByLocal,
    localExports,
    mentionsUiSdk: parsed.content.includes(UI_SDK_SPECIFIER_PREFIX),
    parsed,
    path: toProjectPath(rootDir, absolutePath),
    reExports,
    sourceFile,
    useClient: hasUseClientDirective(sourceFile),
  };
};

/** Export names of a local binding, sorted and unique. */
const getExportNames = (
  file: IndexedFile,
  localName: string | null
): string[] =>
  localName
    ? [...new Set(file.localExports.get(localName) ?? [])].sort(
        compareCodeUnits
      )
    : [];

export type { FileImport, FileReExport, IndexedFile };
export {
  createIndexedFile,
  getExportNames,
  getUiSdkPackageName,
  isUiSdkSpecifier,
  UI_SDK_SPECIFIER_PREFIX,
};
