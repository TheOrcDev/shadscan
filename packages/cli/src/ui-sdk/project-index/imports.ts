import { type CallExpression, isStringLiteral, type Node } from "typescript";
import { compareCodeUnits } from "../../deterministic-order";
import { getUiSdkComponent, isUiSdkPublicEntry } from "../manifest";
import type { FileImport, FileReExport, IndexedFile } from "./files";
import { getUiSdkPackageName, isUiSdkSpecifier } from "./files";
import { getGuard } from "./guards";
import { compareLocations } from "./paths";
import { getNodePosition } from "./syntax";
import type { UiSdkGuard, UiSdkImport, UiSdkImportKind } from "./types";

const RE_EXPORT_KINDS: Readonly<Record<FileReExport["kind"], UiSdkImportKind>> =
  {
    all: "export-all",
    named: "export-named",
    namespace: "export-all",
  };

interface ImportFields {
  readonly exportName: string | null;
  readonly guard: UiSdkGuard | null;
  readonly kind: UiSdkImportKind;
  readonly localName: string | null;
  readonly node: Node;
  readonly specifier: string;
  readonly typeOnly: boolean;
}

const createImport = (file: IndexedFile, fields: ImportFields): UiSdkImport => {
  const position = getNodePosition(file.sourceFile, fields.node);

  return {
    column: position.column,
    componentEntry: getUiSdkComponent(fields.specifier) !== null,
    exportName: fields.exportName,
    file: file.path,
    guard: fields.guard,
    kind: fields.kind,
    line: position.line,
    localName: fields.localName,
    packageName: getUiSdkPackageName(fields.specifier),
    publicEntry: isUiSdkPublicEntry(fields.specifier),
    specifier: fields.specifier,
    typeOnly: fields.typeOnly,
  };
};

const fromFileImport = (
  file: IndexedFile,
  fileImport: FileImport
): UiSdkImport =>
  createImport(file, {
    exportName:
      fileImport.kind === "named" || fileImport.kind === "default"
        ? fileImport.importedName
        : null,
    guard: null,
    kind: fileImport.kind,
    localName: fileImport.localName,
    node: fileImport.node,
    specifier: fileImport.specifier,
    typeOnly: fileImport.typeOnly,
  });

const fromReExport = (file: IndexedFile, reExport: FileReExport): UiSdkImport =>
  createImport(file, {
    exportName: reExport.importedName,
    guard: null,
    kind: RE_EXPORT_KINDS[reExport.kind],
    localName: reExport.exportName,
    node: reExport.node,
    specifier: reExport.specifier,
    typeOnly: reExport.typeOnly,
  });

const fromDynamicImport = (
  file: IndexedFile,
  call: CallExpression
): UiSdkImport | null => {
  const [argument] = call.arguments;

  if (
    !(argument && isStringLiteral(argument) && isUiSdkSpecifier(argument.text))
  ) {
    return null;
  }

  return createImport(file, {
    exportName: null,
    guard: getGuard(file.sourceFile, call),
    kind: "dynamic",
    localName: null,
    node: call,
    specifier: argument.text,
    typeOnly: false,
  });
};

/** Every `@ui-sdk/*` import, re-export and dynamic import of one file. */
const collectFileUiSdkImports = (
  file: IndexedFile,
  dynamicImports: readonly CallExpression[]
): UiSdkImport[] => {
  const imports: UiSdkImport[] = [];

  for (const fileImport of file.imports) {
    if (isUiSdkSpecifier(fileImport.specifier)) {
      imports.push(fromFileImport(file, fileImport));
    }
  }

  for (const reExport of file.reExports) {
    if (isUiSdkSpecifier(reExport.specifier)) {
      imports.push(fromReExport(file, reExport));
    }
  }

  for (const call of dynamicImports) {
    const dynamicImport = fromDynamicImport(file, call);
    if (dynamicImport) {
      imports.push(dynamicImport);
    }
  }

  return imports;
};

const sortImports = (imports: UiSdkImport[]): UiSdkImport[] =>
  imports.sort(
    (left, right) =>
      compareLocations(left, right) ||
      compareCodeUnits(left.localName ?? "", right.localName ?? "")
  );

export { collectFileUiSdkImports, sortImports };
