import { compareCodeUnits } from "../../deterministic-order";
import type { UiSdkIndex } from "./types";

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/** The key every index record keeps its AST handles under. */
const AST_KEY = "ast";

const isAstNode = (value: object): boolean =>
  "kind" in value &&
  "pos" in value &&
  "end" in value &&
  typeof (value as { kind: unknown }).kind === "number";

const toJsonValue = (value: unknown, path: string): JsonValue | undefined => {
  if (value === undefined || typeof value === "function") {
    return;
  }

  if (value === null || typeof value !== "object") {
    return value as JsonValue;
  }

  if (isAstNode(value)) {
    throw new Error(
      `A TypeScript AST node is stored outside "ast" at ${path}.`
    );
  }

  if (Array.isArray(value)) {
    return value.map(
      (item, index) => toJsonValue(item, `${path}[${index}]`) ?? null
    );
  }

  if (value instanceof Map || value instanceof Set) {
    throw new Error(
      `A ${value.constructor.name} is stored at ${path}; the index keeps sorted arrays.`
    );
  }

  const object: { [key: string]: JsonValue } = {};

  for (const key of Object.keys(value).sort(compareCodeUnits)) {
    if (key === AST_KEY) {
      continue;
    }

    const item = toJsonValue(
      (value as Record<string, unknown>)[key],
      `${path}.${key}`
    );

    if (item !== undefined) {
      object[key] = item;
    }
  }

  return object;
};

/**
 * The index as plain JSON data: keys sorted, `ast` handles and functions
 * dropped. Throws if an AST node, `Map` or `Set` is stored anywhere else, so
 * nothing order-dependent or process-bound can reach serialized output.
 */
const toUiSdkIndexJson = (index: UiSdkIndex): JsonValue =>
  toJsonValue(index, "index") ?? null;

/** A stable, byte-comparable rendering of the index. */
const serializeUiSdkIndex = (index: UiSdkIndex): string =>
  `${JSON.stringify(toUiSdkIndexJson(index), null, 2)}\n`;

export type { JsonValue };
export { serializeUiSdkIndex, toUiSdkIndexJson };
