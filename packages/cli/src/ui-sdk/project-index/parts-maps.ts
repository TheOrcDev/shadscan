import {
  type BindingElement,
  type CallExpression,
  type Expression,
  isIdentifier,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isVariableDeclaration,
  type Node,
} from "typescript";
import { getNamedVariableDeclarations } from "../../ast";
import { compareCodeUnits } from "../../deterministic-order";
import type { BoundaryCollector } from "./boundaries";
import type { UiSdkCall } from "./calls";
import { getExportNames, type IndexedFile, isUiSdkSpecifier } from "./files";
import { findExport, type ModuleLinker } from "./links";
import { getLocationId } from "./paths";
import {
  getCompactText,
  getNodePosition,
  getObjectEntries,
  getPropertyNameText,
  getStaticString,
  unwrapExpression,
} from "./syntax";
import type {
  UiSdkGeneratedPart,
  UiSdkPartsBinding,
  UiSdkPartsMap,
  UiSdkPrimitive,
  UiSdkPrimitiveRef,
} from "./types";

const ROOT_SLOT = "root";
const ROOT_PART = "Root";
const SLOT_NAME_SEPARATOR = /[-_\s]+/;

/** `star` → `Star`, `tab-icon` → `TabIcon`, as `createParts` names parts. */
const toPartName = (slot: string): string =>
  slot
    .split(SLOT_NAME_SEPARATOR)
    .filter((segment) => segment.length > 0)
    .map((segment) => `${segment[0]?.toUpperCase() ?? ""}${segment.slice(1)}`)
    .join("");

interface PrimitiveDirectory {
  /** The primitive a `definePrimitive(...)` call created. */
  readonly byCall: ReadonlyMap<CallExpression, UiSdkPrimitive>;
  /** The primitives each file defines. */
  readonly byFile: ReadonlyMap<IndexedFile, readonly UiSdkPrimitive[]>;
}

interface PartsMapContext {
  readonly boundaries: BoundaryCollector;
  readonly file: IndexedFile;
  readonly linker: ModuleLinker;
  readonly primitives: PrimitiveDirectory;
}

const findPrimitiveByExport = (
  primitives: PrimitiveDirectory,
  file: IndexedFile,
  exportName: string
): UiSdkPrimitive | null =>
  primitives.byFile
    .get(file)
    ?.find((primitive) => primitive.exportNames.includes(exportName)) ?? null;

const findPrimitiveByBinding = (
  primitives: PrimitiveDirectory,
  file: IndexedFile,
  binding: string
): UiSdkPrimitive | null =>
  primitives.byFile
    .get(file)
    ?.find((primitive) => primitive.binding === binding) ?? null;

const resolveImportedPrimitive = (
  context: PartsMapContext,
  specifier: string,
  exportName: string
): UiSdkPrimitiveRef => {
  const { file, linker, primitives } = context;
  const target = isUiSdkSpecifier(specifier)
    ? null
    : linker.resolve(file.absolutePath, specifier);

  if (!target) {
    return { exportName, kind: "outside-scan", specifier };
  }

  const primitive = findExport(linker, target, exportName, (candidate, name) =>
    findPrimitiveByExport(primitives, candidate, name)
  );

  return primitive
    ? { kind: "resolved", primitive: primitive.id }
    : { expression: `${specifier}#${exportName}`, kind: "unresolved" };
};

/** Traces createParts' first argument to the primitive it names. */
const resolvePrimitiveRef = (
  context: PartsMapContext,
  argument: Expression
): UiSdkPrimitiveRef => {
  const { file, primitives } = context;
  const expression = unwrapExpression(argument);
  const unresolved: UiSdkPrimitiveRef = {
    expression: getCompactText(file.sourceFile, expression),
    kind: "unresolved",
  };
  const direct = primitives.byCall.get(expression as CallExpression);

  if (direct) {
    return { kind: "resolved", primitive: direct.id };
  }

  if (isIdentifier(expression)) {
    const local = findPrimitiveByBinding(primitives, file, expression.text);
    if (local) {
      return { kind: "resolved", primitive: local.id };
    }

    const binding = file.importsByLocal.get(expression.text);
    if (binding?.importedName) {
      return resolveImportedPrimitive(
        context,
        binding.specifier,
        binding.importedName
      );
    }
    return unresolved;
  }

  if (
    isPropertyAccessExpression(expression) &&
    isIdentifier(expression.expression)
  ) {
    const binding = file.importsByLocal.get(expression.expression.text);
    if (binding?.kind === "namespace") {
      return resolveImportedPrimitive(
        context,
        binding.specifier,
        expression.name.text
      );
    }
  }

  return unresolved;
};

const readGeneratedParts = (
  context: PartsMapContext,
  mapping: Expression | undefined
): UiSdkGeneratedPart[] => {
  const { boundaries, file } = context;
  const object = mapping ? unwrapExpression(mapping) : null;

  if (!(object && isObjectLiteralExpression(object))) {
    if (object) {
      boundaries.add(file, object, "computed-part-name", "createParts");
    }
    return [{ part: ROOT_PART, slot: ROOT_SLOT, tag: null }];
  }

  let rootTag: string | null = null;
  const parts: UiSdkGeneratedPart[] = [];

  for (const entry of getObjectEntries(object)) {
    if (entry.spread) {
      boundaries.add(file, entry.node, "unresolvable-spread", "createParts");
      continue;
    }

    if (entry.name === null) {
      boundaries.add(file, entry.node, "computed-part-name", "createParts");
      continue;
    }

    const tag = getStaticString(entry.value as Expression);

    if (entry.name === ROOT_SLOT) {
      rootTag = tag;
    } else {
      parts.push({ part: toPartName(entry.name), slot: entry.name, tag });
    }
  }

  return [{ part: ROOT_PART, slot: ROOT_SLOT, tag: rootTag }, ...parts];
};

/** The declaration a `createParts(...)` result is assigned to, if any. */
const getAssignedDeclaration = (call: CallExpression): Node | null => {
  let current: Node = call;

  while (
    current.parent &&
    unwrapExpression(current.parent as Expression) === call
  ) {
    current = current.parent;
  }

  return current.parent && isVariableDeclaration(current.parent)
    ? current.parent
    : null;
};

/** The part a destructured element reads: `Star` in `{ Star: RatingStar }`. */
const getBindingElementPart = (element: BindingElement): string | null => {
  if (element.propertyName) {
    return getPropertyNameText(element.propertyName);
  }

  return isIdentifier(element.name) ? element.name.text : null;
};

const readBindings = (
  context: PartsMapContext,
  call: CallExpression
): { bindings: UiSdkPartsBinding[]; objectBinding: string | null } => {
  const declaration = getAssignedDeclaration(call);
  const bindings: UiSdkPartsBinding[] = [];

  if (!(declaration && isVariableDeclaration(declaration))) {
    return { bindings, objectBinding: null };
  }

  if (isIdentifier(declaration.name)) {
    return { bindings, objectBinding: declaration.name.text };
  }

  if (!isObjectBindingPattern(declaration.name)) {
    return { bindings, objectBinding: null };
  }

  for (const element of declaration.name.elements) {
    if (element.dotDotDotToken) {
      continue;
    }

    const part = getBindingElementPart(element);

    if (!(part && isIdentifier(element.name))) {
      context.boundaries.add(
        context.file,
        element,
        "computed-part-name",
        "createParts"
      );
      continue;
    }

    bindings.push({ localName: element.name.text, part });
  }

  return { bindings, objectBinding: null };
};

/** `const RatingStar = parts.Star`: aliases of an object binding's parts. */
const readObjectAliases = (
  file: IndexedFile,
  objectBinding: string | null
): UiSdkPartsBinding[] => {
  if (!objectBinding) {
    return [];
  }

  const aliases: UiSdkPartsBinding[] = [];

  for (const localName of file.localExports.keys()) {
    for (const declaration of getNamedVariableDeclarations(
      file.sourceFile,
      localName
    )) {
      const initializer = declaration.initializer
        ? unwrapExpression(declaration.initializer)
        : null;

      if (
        initializer &&
        isPropertyAccessExpression(initializer) &&
        isIdentifier(initializer.expression) &&
        initializer.expression.text === objectBinding
      ) {
        aliases.push({ localName, part: initializer.name.text });
      }
    }
  }

  return aliases;
};

const readExports = (
  file: IndexedFile,
  bindings: readonly UiSdkPartsBinding[],
  objectBinding: string | null,
  parts: readonly UiSdkGeneratedPart[]
): { exportName: string; part: string }[] => {
  const exports: { exportName: string; part: string }[] = [];

  for (const binding of bindings) {
    for (const exportName of getExportNames(file, binding.localName)) {
      exports.push({ exportName, part: binding.part });
    }
  }

  for (const exportName of getExportNames(file, objectBinding)) {
    for (const { part } of parts) {
      exports.push({ exportName: `${exportName}.${part}`, part });
    }
  }

  return exports.sort((left, right) =>
    compareCodeUnits(left.exportName, right.exportName)
  );
};

/** Reads one `createParts(primitive, { slot: "tag" })` call. */
const readPartsMap = (
  context: Omit<PartsMapContext, "file">,
  file: IndexedFile,
  { call }: UiSdkCall
): UiSdkPartsMap => {
  const fileContext: PartsMapContext = { ...context, file };
  const position = getNodePosition(file.sourceFile, call);
  const location = {
    column: position.column,
    file: file.path,
    line: position.line,
  };
  const [primitiveArgument, mapping] = call.arguments;
  const primitive = primitiveArgument
    ? resolvePrimitiveRef(fileContext, primitiveArgument)
    : ({ expression: "", kind: "unresolved" } as const);
  const parts = readGeneratedParts(fileContext, mapping);
  const { bindings: destructured, objectBinding } = readBindings(
    fileContext,
    call
  );
  const bindings = [...destructured, ...readObjectAliases(file, objectBinding)];

  if (primitive.kind === "outside-scan") {
    context.boundaries.add(
      file,
      primitiveArgument ?? call,
      "primitive-outside-scan",
      `${primitive.exportName} from ${primitive.specifier}`
    );
  } else if (primitive.kind === "unresolved") {
    context.boundaries.add(
      file,
      primitiveArgument ?? call,
      "primitive-unresolved",
      primitive.expression
    );
  }

  return {
    ...location,
    ast: { call },
    bindings,
    exports: readExports(file, bindings, objectBinding, parts),
    id: getLocationId(location),
    objectBinding,
    parts,
    primitive,
  };
};

export type { PrimitiveDirectory };
export { readPartsMap, toPartName };
