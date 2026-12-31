import {
  type Expression,
  isBinaryExpression,
  isConditionalExpression,
  isElementAccessExpression,
  isIdentifier,
  isPropertyAccessExpression,
} from "typescript";
import { getNamedVariableDeclarations } from "../../ast";
import type { FileImport, IndexedFile } from "./files";
import { isUiSdkSpecifier } from "./files";
import type { ModuleLinker } from "./links";
import { getEntryParts, type LocalPartModules } from "./local-modules";
import { isLogicalOperator, unwrapExpression } from "./syntax";
import type { UiSdkPartRef, UiSdkPartResolution, UiSdkPartsMap } from "./types";

const COMPONENT_NAME_PATTERN = /^[A-Z]/;
const MAX_ALIAS_DEPTH = 4;

type TagBinding =
  | {
      readonly kind: "namespace";
      /** The entry, for a namespace import of a shipped component. */
      readonly entry: string | null;
      readonly parts: ReadonlyMap<string, UiSdkPartRef>;
      readonly resolution: UiSdkPartResolution;
    }
  | {
      readonly kind: "part";
      readonly ref: UiSdkPartRef;
      readonly resolution: UiSdkPartResolution;
    }
  | { readonly kind: "unknown-part" };

type TagTarget =
  | { readonly kind: "computed" }
  | {
      readonly kind: "part";
      readonly ref: UiSdkPartRef;
      readonly resolution: UiSdkPartResolution;
    }
  | { readonly kind: "unknown-part" }
  | null;

interface TagResolver {
  readonly resolve: (tagName: string) => TagTarget;
}

interface TagContext {
  readonly linker: ModuleLinker;
  readonly localModules: LocalPartModules;
}

const getMemberParts = (
  parts: ReadonlyMap<string, UiSdkPartRef>,
  prefix: string
): Map<string, UiSdkPartRef> => {
  const members = new Map<string, UiSdkPartRef>();

  for (const [name, ref] of parts) {
    if (name.startsWith(`${prefix}.`)) {
      members.set(name.slice(prefix.length + 1), ref);
    }
  }

  return members;
};

const getEntryBinding = (fileImport: FileImport): TagBinding | null => {
  const parts = getEntryParts(fileImport.specifier);

  if (!parts) {
    return null;
  }

  if (fileImport.kind === "namespace" || fileImport.kind === "default") {
    return {
      entry: fileImport.specifier,
      kind: "namespace",
      parts,
      resolution: "entry-namespace",
    };
  }

  const ref = fileImport.importedName
    ? parts.get(fileImport.importedName)
    : null;

  if (ref) {
    return { kind: "part", ref, resolution: "entry-import" };
  }

  return COMPONENT_NAME_PATTERN.test(fileImport.importedName ?? "")
    ? { kind: "unknown-part" }
    : null;
};

const getLocalModuleBinding = (
  file: IndexedFile,
  fileImport: FileImport,
  context: TagContext
): TagBinding | null => {
  const target = context.linker.resolve(
    file.absolutePath,
    fileImport.specifier,
    context.localModules.targets
  );
  const parts = target ? context.localModules.byFile.get(target) : null;

  if (!parts) {
    return null;
  }

  if (fileImport.kind === "namespace") {
    return {
      entry: null,
      kind: "namespace",
      parts,
      resolution: "local-namespace",
    };
  }

  const importedName = fileImport.importedName ?? "";
  const ref = parts.get(importedName);

  if (ref) {
    return { kind: "part", ref, resolution: "local-module" };
  }

  const members = getMemberParts(parts, importedName);
  return members.size > 0
    ? {
        entry: null,
        kind: "namespace",
        parts: members,
        resolution: "local-namespace",
      }
    : null;
};

const addPartsMapBindings = (
  bindings: Map<string, TagBinding>,
  partsMap: UiSdkPartsMap
): void => {
  for (const { localName, part } of partsMap.bindings) {
    bindings.set(localName, {
      kind: "part",
      ref: { entry: null, part, partsMap: partsMap.id },
      resolution: "same-file",
    });
  }

  if (partsMap.objectBinding) {
    bindings.set(partsMap.objectBinding, {
      entry: null,
      kind: "namespace",
      parts: new Map(
        partsMap.parts.map(({ part }) => [
          part,
          { entry: null, part, partsMap: partsMap.id },
        ])
      ),
      resolution: "same-file",
    });
  }
};

/**
 * The module-level names in a file that are UI SDK parts: imports from
 * component entries and local part modules, and same-file `createParts`
 * outputs.
 */
const collectTagBindings = (
  file: IndexedFile,
  partsMaps: readonly UiSdkPartsMap[],
  context: TagContext
): Map<string, TagBinding> => {
  const bindings = new Map<string, TagBinding>();

  for (const fileImport of file.imports) {
    if (!fileImport.localName || fileImport.typeOnly) {
      continue;
    }

    const binding = isUiSdkSpecifier(fileImport.specifier)
      ? getEntryBinding(fileImport)
      : getLocalModuleBinding(file, fileImport, context);

    if (binding) {
      bindings.set(fileImport.localName, binding);
    }
  }

  for (const partsMap of partsMaps) {
    addPartsMapBindings(bindings, partsMap);
  }

  return bindings;
};

const resolveMember = (binding: TagBinding, member: string): TagTarget => {
  if (binding.kind !== "namespace") {
    return { kind: "unknown-part" };
  }

  const ref = binding.parts.get(member);

  if (ref) {
    return { kind: "part", ref, resolution: binding.resolution };
  }

  return binding.entry ? { kind: "unknown-part" } : null;
};

/** The operands a conditional or logical expression may evaluate to. */
const getBranches = (expression: Expression): Expression[] => {
  if (isConditionalExpression(expression)) {
    return [expression.whenTrue, expression.whenFalse];
  }

  return isBinaryExpression(expression) &&
    isLogicalOperator(expression.operatorToken.kind)
    ? [expression.left, expression.right]
    : [];
};

const createTagResolver = (
  file: IndexedFile,
  bindings: ReadonlyMap<string, TagBinding>
): TagResolver => {
  const cache = new Map<string, TagTarget>();

  const resolveName = (tagName: string, depth: number): TagTarget => {
    const [root = "", ...members] = tagName.split(".");
    const binding = bindings.get(root);

    if (binding) {
      if (members.length === 0) {
        return binding.kind === "namespace" ? null : binding;
      }
      return resolveMember(binding, members.join("."));
    }

    return members.length === 0 && COMPONENT_NAME_PATTERN.test(root)
      ? resolveAlias(root, depth)
      : null;
  };

  const resolveExpression = (
    expression: Expression,
    depth: number
  ): TagTarget => {
    const unwrapped = unwrapExpression(expression);

    if (isIdentifier(unwrapped) || isPropertyAccessExpression(unwrapped)) {
      const target = resolveName(unwrapped.getText(file.sourceFile), depth + 1);
      return target?.kind === "part"
        ? { ...target, resolution: "alias" }
        : target;
    }

    if (isElementAccessExpression(unwrapped)) {
      const object = unwrapExpression(unwrapped.expression);
      return isIdentifier(object) &&
        bindings.get(object.text)?.kind === "namespace"
        ? { kind: "computed" }
        : null;
    }

    return getBranches(unwrapped).some(
      (branch) => resolveExpression(branch, depth + 1) !== null
    )
      ? { kind: "computed" }
      : null;
  };

  const resolveAlias = (name: string, depth: number): TagTarget => {
    if (depth > MAX_ALIAS_DEPTH) {
      return null;
    }

    const [declaration] = getNamedVariableDeclarations(file.sourceFile, name);
    return declaration?.initializer
      ? resolveExpression(declaration.initializer, depth)
      : null;
  };

  return {
    resolve: (tagName) => {
      if (!cache.has(tagName)) {
        cache.set(tagName, resolveName(tagName, 0));
      }
      return cache.get(tagName) ?? null;
    },
  };
};

export type { TagBinding, TagContext, TagResolver, TagTarget };
export { collectTagBindings, createTagResolver };
