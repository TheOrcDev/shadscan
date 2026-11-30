import {
  type Expression,
  forEachChild,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isFunctionExpression,
  isIdentifier,
  isMethodDeclaration,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isStringLiteral,
  isTypeAssertionExpression,
  type Node,
  type ObjectLiteralExpression,
  SyntaxKind,
} from "typescript";
import { type ParsedSourceFile, parseProjectSourceFiles } from "../ast";
import type { ProjectDiscovery } from "../discovery";

/**
 * How a meta entry sets a field. An expression such as `loaderData.title`
 * is present but cannot be read statically, so it counts as present; empty
 * strings, `null`, and `undefined` do not.
 */
type MetaFieldValue = "empty" | "present";

interface TanstackMetaEntry {
  line: number;
  /** Statically known values of string-literal fields. */
  literals: Map<string, string>;
  values: Map<string, MetaFieldValue>;
}

interface TanstackMetaFile {
  entries: TanstackMetaEntry[];
  filePath: string;
  hasHeadOption: boolean;
}

// Cheap prefilter so only files that can hold a meta entry are walked.
const META_ENTRY_TEXT_PATTERN = /\b(?:content|title)\s*:/;

const unwrapExpression = (expression: Expression): Expression => {
  let current = expression;

  while (
    isAsExpression(current) ||
    isNonNullExpression(current) ||
    isParenthesizedExpression(current) ||
    isSatisfiesExpression(current) ||
    isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }

  return current;
};

const getPropertyName = (node: Node): string | null =>
  isIdentifier(node) || isStringLiteral(node) ? node.text : null;

const getValueState = (value: Expression): MetaFieldValue => {
  if (isStringLiteral(value) || isNoSubstitutionTemplateLiteral(value)) {
    return value.text.trim().length > 0 ? "present" : "empty";
  }

  if (
    value.kind === SyntaxKind.NullKeyword ||
    (isIdentifier(value) && value.text === "undefined")
  ) {
    return "empty";
  }

  return "present";
};

const hasAsyncModifier = (node: Node): boolean =>
  (isArrowFunction(node) ||
    isFunctionExpression(node) ||
    isMethodDeclaration(node)) &&
  Boolean(
    node.modifiers?.some(
      (modifier) => modifier.kind === SyntaxKind.AsyncKeyword
    )
  );

/**
 * A route `head` option: `head: () => …`, `head: function () {…}`, or
 * `head() {…}`. Async head functions were never recognized, and whether
 * TanStack accepts them is unverified, so they stay out of scope.
 */
const isHeadOption = (node: Node): boolean => {
  if (isMethodDeclaration(node)) {
    return getPropertyName(node.name) === "head" && !hasAsyncModifier(node);
  }

  if (!(isPropertyAssignment(node) && getPropertyName(node.name) === "head")) {
    return false;
  }

  const initializer = unwrapExpression(node.initializer);
  return (
    (isArrowFunction(initializer) || isFunctionExpression(initializer)) &&
    !hasAsyncModifier(initializer)
  );
};

const toEntry = (
  file: ParsedSourceFile,
  object: ObjectLiteralExpression
): TanstackMetaEntry => {
  const literals = new Map<string, string>();
  const values = new Map<string, MetaFieldValue>();

  for (const property of object.properties) {
    const name = isPropertyAssignment(property)
      ? getPropertyName(property.name)
      : null;

    if (!(name && isPropertyAssignment(property))) {
      continue;
    }

    const initializer = unwrapExpression(property.initializer);
    values.set(name, getValueState(initializer));

    if (isStringLiteral(initializer)) {
      literals.set(name, initializer.text);
    }
  }

  return {
    line:
      file.sourceFile.getLineAndCharacterOfPosition(
        object.getStart(file.sourceFile)
      ).line + 1,
    literals,
    values,
  };
};

const readMetaFile = (file: ParsedSourceFile): TanstackMetaFile => {
  const entries: TanstackMetaEntry[] = [];
  let hasHeadOption = false;

  const visit = (node: Node): void => {
    hasHeadOption ||= isHeadOption(node);

    if (isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        const entry = unwrapExpression(element);

        if (isObjectLiteralExpression(entry)) {
          entries.push(toEntry(file, entry));
        }
      }
    }

    forEachChild(node, visit);
  };

  visit(file.sourceFile);
  return { entries, filePath: file.filePath, hasHeadOption };
};

/**
 * Reads TanStack-style meta entries — object literals listed in an array,
 * the shape `head()` returns in `meta` (directly or through a helper such
 * as `seo()`). Fields are judged per entry, so a `title:` or `content:` key
 * in loader data, a schema, or a type never counts as document metadata.
 */
const getTanstackMetaFiles = async (
  project: ProjectDiscovery
): Promise<TanstackMetaFile[]> => {
  const files = await parseProjectSourceFiles(project);

  return files
    .filter((file) => META_ENTRY_TEXT_PATTERN.test(file.content))
    .map(readMetaFile);
};

const hasPresentField = (entry: TanstackMetaEntry, field: string): boolean =>
  entry.values.get(field) === "present";

/**
 * Finds an entry that names itself with one of `names` under one of `keys`
 * (`name: "description"`, `property: "og:image"`) and sets a content value
 * in the same object literal.
 */
const findContentEntry = (
  entries: TanstackMetaEntry[],
  keys: readonly string[],
  names: readonly string[]
): TanstackMetaEntry | undefined =>
  entries.find(
    (entry) =>
      keys.some((key) => names.includes(entry.literals.get(key) ?? "")) &&
      hasPresentField(entry, "content")
  );

export type { TanstackMetaEntry, TanstackMetaFile };
export { findContentEntry, getTanstackMetaFiles, hasPresentField };
