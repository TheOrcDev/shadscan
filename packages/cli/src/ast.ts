import {
  type ArrowFunction,
  type BinaryExpression,
  type CallExpression,
  createSourceFile,
  type Expression,
  type FunctionExpression,
  forEachChild,
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isComputedPropertyName,
  isConditionalExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxFragment,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isJsxSpreadAttribute,
  isJsxText,
  isMethodDeclaration,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isTemplateExpression,
  isVariableDeclaration,
  type JsxChild,
  type JsxElement,
  type JsxOpeningLikeElement,
  type JsxSelfClosingElement,
  type Node,
  type ObjectLiteralElementLike,
  type ObjectLiteralExpression,
  type PropertyName,
  ScriptKind,
  ScriptTarget,
  type SourceFile,
  SyntaxKind,
  type TemplateExpression,
  type VariableDeclaration,
} from "typescript";
import type { ProjectDiscovery } from "./discovery";
import {
  getProjectSourceFiles,
  type SourceFile as ProjectSourceFile,
} from "./rules/source-files";

interface ParsedSourceFile {
  content: string;
  filePath: string;
  sourceFile: SourceFile;
}

interface JsxNodeVisit {
  ancestors: Node[];
  file: ParsedSourceFile;
  node: JsxElement | JsxOpeningLikeElement;
}

interface SourceScope {
  content: string;
  end: number;
  file: ParsedSourceFile;
  line: number;
  start: number;
}

type EvidenceState = "invalid" | "unknown" | "valid";
type TextExpressionResolver = (expression: Expression) => EvidenceState;
type StaticJsxValue = boolean | null | number | string | undefined;

type JsxAttributeValue =
  | { kind: "absent" }
  | { kind: "dynamic" }
  | { kind: "static"; value: StaticJsxValue };

interface OwnerRange {
  end: number;
  start: number;
}

interface NamedFunctionDeclaration {
  /**
   * Start of the variable declaration that binds the function, or null for a
   * function declaration.
   */
  bindingStart: number | null;
  node: Node;
}

interface DeclarationIndex {
  /** Function declarations and function-initialized variables, in walk order. */
  functions: Map<string, NamedFunctionDeclaration[]>;
  /** Identifier-named variable declarations with initializers, in walk order. */
  variables: Map<string, VariableDeclaration[]>;
}

const UPPERCASE_COMPONENT_PATTERN = /^[A-Z]/;
// `.mjs`/`.mts`/`.cjs`/`.cts` only reach the index as root Vite configs.
const SCRIPT_FILE_PATTERN = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const parsedSourceFileCache = new WeakMap<
  ProjectDiscovery,
  Promise<ParsedSourceFile[]>
>();
// Keyed by the source index's file objects, so every rule that parses the same
// indexed file shares one AST with `parseProjectSourceFiles`.
const parsedFileCache = new WeakMap<ProjectSourceFile, ParsedSourceFile>();
const globalPatternCache = new WeakMap<RegExp, RegExp>();
const outerFunctionOwnerCache = new WeakMap<SourceFile, OwnerRange[]>();
const declarationIndexCache = new WeakMap<SourceFile, DeclarationIndex>();

const getScriptKind = (filePath: string): ScriptKind => {
  if (filePath.endsWith(".tsx")) {
    return ScriptKind.TSX;
  }

  if (filePath.endsWith(".jsx")) {
    return ScriptKind.JSX;
  }

  return filePath.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JS;
};

const createParsedSourceFile = (
  file: ProjectSourceFile,
  scriptKind: ScriptKind
): ParsedSourceFile => ({
  content: file.content,
  filePath: file.path,
  sourceFile: createSourceFile(
    file.path,
    file.content,
    ScriptTarget.Latest,
    true,
    scriptKind
  ),
});

/**
 * Parses a project source file once and reuses the AST for later calls with
 * the same file object. Files from `getProjectSourceFiles` therefore share the
 * AST that `parseProjectSourceFiles` holds.
 *
 * The cached AST uses the script kind implied by the file extension. Passing a
 * different `scriptKind` returns a fresh, uncached parse, so callers that
 * deliberately parse with another kind keep their exact behavior without
 * retaining a second AST.
 */
const getParsedSourceFile = (
  file: ProjectSourceFile,
  scriptKind: ScriptKind = getScriptKind(file.path)
): ParsedSourceFile => {
  if (scriptKind !== getScriptKind(file.path)) {
    return createParsedSourceFile(file, scriptKind);
  }

  const cachedFile = parsedFileCache.get(file);

  if (cachedFile) {
    return cachedFile;
  }

  const parsedFile = createParsedSourceFile(file, scriptKind);
  parsedFileCache.set(file, parsedFile);
  return parsedFile;
};

const loadParsedSourceFiles = async (
  project: ProjectDiscovery
): Promise<ParsedSourceFile[]> => {
  const sourceFiles = (await getProjectSourceFiles(project)).filter((file) =>
    SCRIPT_FILE_PATTERN.test(file.path)
  );
  const files: ParsedSourceFile[] = [];

  for (const file of sourceFiles) {
    files.push(getParsedSourceFile(file));
  }

  return files;
};

const isFunctionOwner = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

const getNearestFunctionOwner = (ancestors: Node[]): Node | null => {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index];

    if (ancestor && isFunctionOwner(ancestor)) {
      return ancestor;
    }
  }

  return null;
};

const getJsxOwnerKey = (file: ParsedSourceFile, ancestors: Node[]): string => {
  const owner = getNearestFunctionOwner(ancestors);

  return JSON.stringify([
    file.filePath,
    owner?.getStart(file.sourceFile) ?? null,
    owner?.getEnd() ?? null,
  ]);
};

const getGlobalPattern = (pattern: RegExp): RegExp => {
  const cachedPattern = globalPatternCache.get(pattern);

  if (cachedPattern) {
    return cachedPattern;
  }

  const flags = pattern.flags.includes("g")
    ? pattern.flags
    : `${pattern.flags}g`;
  const globalPattern = new RegExp(pattern.source, flags);
  globalPatternCache.set(pattern, globalPattern);
  return globalPattern;
};

// `matchAll` iterates a clone of the matcher, so the cached global pattern's
// `lastIndex` is never advanced and it can be shared between calls.
const getPatternIndexes = (content: string, pattern: RegExp): number[] =>
  [...content.matchAll(getGlobalPattern(pattern))].map((match) => match.index);

/** Outermost function owners of a file, in source order, collected once. */
const getOuterFunctionOwnerRanges = (
  sourceFile: SourceFile
): readonly OwnerRange[] => {
  const cachedOwners = outerFunctionOwnerCache.get(sourceFile);

  if (cachedOwners) {
    return cachedOwners;
  }

  const owners: OwnerRange[] = [];

  walkNodes(sourceFile, (node, ancestors) => {
    if (
      isFunctionOwner(node) &&
      !ancestors.some((ancestor) => isFunctionOwner(ancestor))
    ) {
      owners.push({ end: node.getEnd(), start: node.getStart(sourceFile) });
    }
  });

  outerFunctionOwnerCache.set(sourceFile, owners);
  return owners;
};

const getOwnedSourceScopes = (
  file: ParsedSourceFile,
  pattern: RegExp
): SourceScope[] => {
  const owners = getOuterFunctionOwnerRanges(file.sourceFile);
  const scopes = new Map<string, SourceScope>();

  for (const matchIndex of getPatternIndexes(file.content, pattern)) {
    const owner = owners.find(
      (range) => range.start <= matchIndex && range.end >= matchIndex
    );
    const start = owner?.start ?? 0;
    const end = owner?.end ?? file.content.length;
    const key = `${start}:${end}`;

    if (scopes.has(key)) {
      continue;
    }

    scopes.set(key, {
      content: file.content.slice(start, end),
      end,
      file,
      line: file.sourceFile.getLineAndCharacterOfPosition(matchIndex).line + 1,
      start,
    });
  }

  return [...scopes.values()];
};

const getSourceScopeMatchLine = (
  scope: SourceScope,
  pattern: RegExp
): number => {
  const matchIndex = getPatternIndexes(scope.content, pattern)[0];

  if (matchIndex === undefined) {
    return scope.line;
  }

  return (
    scope.file.sourceFile.getLineAndCharacterOfPosition(
      scope.start + matchIndex
    ).line + 1
  );
};

const findOwnedSourceScopes = async (
  project: ProjectDiscovery,
  pattern: RegExp
): Promise<SourceScope[]> => {
  const files = await parseProjectSourceFiles(project);
  return files.flatMap((file) => getOwnedSourceScopes(file, pattern));
};

const parseProjectSourceFiles = (
  project: ProjectDiscovery
): Promise<ParsedSourceFile[]> => {
  const cachedFiles = parsedSourceFileCache.get(project);

  if (cachedFiles) {
    return cachedFiles;
  }

  const files = loadParsedSourceFiles(project);
  parsedSourceFileCache.set(project, files);
  return files;
};

const getJsxTagName = (node: JsxOpeningLikeElement): string | null => {
  const tagName = node.tagName;

  if (isIdentifier(tagName)) {
    return tagName.text;
  }

  return tagName.getText();
};

const getExpressionAttributeValue = (
  expression: Expression
): JsxAttributeValue => {
  if (
    isStringLiteral(expression) ||
    isNoSubstitutionTemplateLiteral(expression)
  ) {
    return { kind: "static", value: expression.text };
  }

  if (isNumericLiteral(expression)) {
    return { kind: "static", value: Number(expression.text) };
  }

  if (expression.kind === SyntaxKind.TrueKeyword) {
    return { kind: "static", value: true };
  }

  if (expression.kind === SyntaxKind.FalseKeyword) {
    return { kind: "static", value: false };
  }

  if (expression.kind === SyntaxKind.NullKeyword) {
    return { kind: "static", value: null };
  }

  if (isIdentifier(expression) && expression.text === "undefined") {
    return { kind: "static", value: undefined };
  }

  return { kind: "dynamic" };
};

const getJsxAttributeValue = (
  node: JsxOpeningLikeElement,
  name: string
): JsxAttributeValue => {
  for (const property of node.attributes.properties) {
    if (!isJsxAttribute(property) || property.name.getText() !== name) {
      continue;
    }

    if (!property.initializer) {
      return { kind: "static", value: true };
    }

    if (isStringLiteral(property.initializer)) {
      return { kind: "static", value: property.initializer.text };
    }

    if (!isJsxExpression(property.initializer)) {
      return { kind: "dynamic" };
    }

    if (!property.initializer.expression) {
      return { kind: "static", value: undefined };
    }

    return getExpressionAttributeValue(property.initializer.expression);
  }

  return { kind: "absent" };
};

const getLiteralAttributeIdentity = (value: string): string | null =>
  value.trim().length > 0 ? `literal:${value}` : null;

const getJsxAttributeIdentity = (
  node: JsxOpeningLikeElement,
  name: string
): string | null => {
  for (const property of node.attributes.properties) {
    if (!isJsxAttribute(property) || property.name.getText() !== name) {
      continue;
    }

    const initializer = property.initializer;
    if (!initializer) {
      return null;
    }

    if (isStringLiteral(initializer)) {
      return getLiteralAttributeIdentity(initializer.text);
    }

    if (!(isJsxExpression(initializer) && initializer.expression)) {
      return null;
    }

    const expression = initializer.expression;
    if (
      isStringLiteral(expression) ||
      isNoSubstitutionTemplateLiteral(expression)
    ) {
      return getLiteralAttributeIdentity(expression.text);
    }

    const expressionText = expression.getText().trim();
    return expressionText.length > 0 ? `expression:${expressionText}` : null;
  }

  return null;
};

const getOwnerScopedJsxAttributeIdentity = (
  file: ParsedSourceFile,
  ancestors: Node[],
  node: JsxOpeningLikeElement,
  name: string
): string | null => {
  const identity = getJsxAttributeIdentity(node, name);

  return identity
    ? JSON.stringify([getJsxOwnerKey(file, ancestors), identity])
    : null;
};

const getJsxAttribute = (
  node: JsxOpeningLikeElement,
  name: string
): string | true | null => {
  const attribute = getJsxAttributeValue(node, name);

  if (attribute.kind === "absent") {
    return null;
  }

  if (attribute.kind === "static" && typeof attribute.value === "string") {
    return attribute.value;
  }

  return true;
};

/**
 * Statically known class names on a JSX element's `className` (or `class`).
 *
 * Conditional policy:
 * - `always`: classes applied on every render. These come from string and
 *   template literals, string concatenation, unconditional arguments of
 *   `cn`/`clsx`/`cx`/`classNames`/`twMerge`/`twJoin`/`cva`, and clsx object
 *   keys whose value is literally `true`.
 * - `conditional`: classes applied on some renders. These come from ternary
 *   branches, `&&`/`||`/`??` operands, other clsx object keys, `cva`
 *   variants and compound variants, and values returned by a render-prop
 *   className function (`({ isActive }) => ...`).
 * - `possible`: string tokens found where shadscan cannot tell how they are
 *   used, such as arguments of unrecognized calls
 *   (`buttonVariants({ className: "outline-none" })`). They may or may not
 *   end up as classes.
 *
 * Rules that need a class on every render (such as `sr-only` hiding) read
 * `always`. Rules that care whether a class can apply at all (such as outline
 * suppression) read all three lists. `isDynamic` is set whenever part of the
 * value cannot be resolved. Text glued to a non-literal part (`text-${size}`,
 * `"px-" + size`) is dropped instead of producing a partial token.
 */
interface StaticClassNames {
  always: string[];
  conditional: string[];
  isDynamic: boolean;
  possible: string[];
}

type ClassBucket = "always" | "conditional" | "possible";
type ConcatenationPart = Expression | string;

const CLASS_NAME_ATTRIBUTES = ["className", "class"];
const CLASS_NAME_FUNCTIONS = new Set([
  "classNames",
  "classnames",
  "clsx",
  "cn",
  "cva",
  "cx",
  "twJoin",
  "twMerge",
]);
const CVA_CLASS_KEYS = new Set(["class", "className"]);
const CLASS_TOKEN_SEPARATOR_PATTERN = /\s+/;

const addClassTokens = (
  tokens: readonly string[],
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  for (const token of tokens) {
    if (token.length > 0) {
      result[bucket].push(token);
    }
  }
};

const unwrapClassExpression = (expression: Expression): Expression => {
  let current = expression;

  while (
    isParenthesizedExpression(current) ||
    isAsExpression(current) ||
    isSatisfiesExpression(current) ||
    isNonNullExpression(current)
  ) {
    current = current.expression;
  }

  return current;
};

const getClassFunctionName = (expression: Expression): string | null => {
  if (isIdentifier(expression)) {
    return expression.text;
  }

  return isPropertyAccessExpression(expression) ? expression.name.text : null;
};

const getStaticPropertyName = (name: PropertyName): string | null => {
  if (isIdentifier(name) || isStringLiteral(name)) {
    return name.text;
  }

  if (
    isComputedPropertyName(name) &&
    (isStringLiteral(name.expression) ||
      isNoSubstitutionTemplateLiteral(name.expression))
  ) {
    return name.expression.text;
  }

  return null;
};

/**
 * Collects every string literal token below `node` into `possible`. Used for
 * expressions whose strings may or may not become classes.
 */
const collectPossibleClassNames = (
  node: Node,
  result: StaticClassNames
): void => {
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) {
    addClassTokens(
      node.text.split(CLASS_TOKEN_SEPARATOR_PATTERN),
      "possible",
      result
    );
    return;
  }

  forEachChild(node, (child) => collectPossibleClassNames(child, result));
};

/**
 * Reads literal text joined with non-literal parts, as in template literals
 * and `+` concatenation. Whole tokens in the text apply with `bucket`; a token
 * touching a non-literal part is dropped because its full value is unknown.
 */
const collectConcatenatedClassNames = (
  parts: readonly ConcatenationPart[],
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  const chunks: string[] = [""];

  for (const part of parts) {
    if (typeof part === "string") {
      chunks[chunks.length - 1] += part;
    } else {
      result.isDynamic = true;
      collectClassNames(part, bucket, result);
      chunks.push("");
    }
  }

  for (const [index, chunk] of chunks.entries()) {
    const tokens = chunk.split(CLASS_TOKEN_SEPARATOR_PATTERN);
    const start = index === 0 ? 0 : 1;
    const end = index === chunks.length - 1 ? tokens.length : tokens.length - 1;
    addClassTokens(tokens.slice(start, end), bucket, result);
  }
};

const getTemplateParts = (
  template: TemplateExpression
): ConcatenationPart[] => [
  template.head.text,
  ...template.templateSpans.flatMap((span) => [
    span.expression,
    span.literal.text,
  ]),
];

const getConcatenationParts = (expression: Expression): ConcatenationPart[] => {
  const current = unwrapClassExpression(expression);

  if (
    isBinaryExpression(current) &&
    current.operatorToken.kind === SyntaxKind.PlusToken
  ) {
    return [
      ...getConcatenationParts(current.left),
      ...getConcatenationParts(current.right),
    ];
  }

  if (isStringLiteral(current) || isNoSubstitutionTemplateLiteral(current)) {
    return [current.text];
  }

  return isTemplateExpression(current) ? getTemplateParts(current) : [current];
};

const collectObjectClassNames = (
  object: ObjectLiteralExpression,
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  for (const property of object.properties) {
    if (isShorthandPropertyAssignment(property)) {
      addClassTokens([property.name.text], "conditional", result);
      continue;
    }

    const name = isPropertyAssignment(property)
      ? getStaticPropertyName(property.name)
      : null;

    if (!(name && isPropertyAssignment(property))) {
      result.isDynamic = true;
      continue;
    }

    const value = unwrapClassExpression(property.initializer);

    if (value.kind === SyntaxKind.FalseKeyword) {
      continue;
    }

    const isUnconditional =
      bucket === "always" && value.kind === SyntaxKind.TrueKeyword;
    addClassTokens(
      name.split(CLASS_TOKEN_SEPARATOR_PATTERN),
      isUnconditional ? "always" : "conditional",
      result
    );
  }
};

const getObjectPropertyValue = (
  object: ObjectLiteralExpression,
  name: string
): Expression | null => {
  for (const property of object.properties) {
    if (
      isPropertyAssignment(property) &&
      getStaticPropertyName(property.name) === name
    ) {
      return unwrapClassExpression(property.initializer);
    }
  }

  return null;
};

const collectCvaVariantOptionClassNames = (
  variant: ObjectLiteralElementLike,
  result: StaticClassNames
): void => {
  const options = isPropertyAssignment(variant)
    ? unwrapClassExpression(variant.initializer)
    : null;

  if (!(options && isObjectLiteralExpression(options))) {
    result.isDynamic = true;
    return;
  }

  for (const option of options.properties) {
    if (isPropertyAssignment(option)) {
      collectClassNames(option.initializer, "conditional", result);
    } else {
      result.isDynamic = true;
    }
  }
};

const collectCvaCompoundVariantClassNames = (
  compoundVariants: Expression,
  result: StaticClassNames
): void => {
  if (!isArrayLiteralExpression(compoundVariants)) {
    result.isDynamic = true;
    return;
  }

  for (const element of compoundVariants.elements) {
    const compound = unwrapClassExpression(element);

    if (!isObjectLiteralExpression(compound)) {
      result.isDynamic = true;
      continue;
    }

    for (const key of CVA_CLASS_KEYS) {
      const value = getObjectPropertyValue(compound, key);

      if (value) {
        collectClassNames(value, "conditional", result);
      }
    }
  }
};

const collectCvaConfigClassNames = (
  config: Expression,
  result: StaticClassNames
): void => {
  const object = unwrapClassExpression(config);

  if (!isObjectLiteralExpression(object)) {
    result.isDynamic = true;
    return;
  }

  const variants = getObjectPropertyValue(object, "variants");

  if (variants && isObjectLiteralExpression(variants)) {
    for (const variant of variants.properties) {
      collectCvaVariantOptionClassNames(variant, result);
    }
  } else if (variants) {
    result.isDynamic = true;
  }

  const compoundVariants = getObjectPropertyValue(object, "compoundVariants");

  if (compoundVariants) {
    collectCvaCompoundVariantClassNames(compoundVariants, result);
  }
};

const collectCallClassNames = (
  call: CallExpression,
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  const functionName = getClassFunctionName(call.expression);

  if (!(functionName && CLASS_NAME_FUNCTIONS.has(functionName))) {
    result.isDynamic = true;
    collectPossibleClassNames(call, result);
    return;
  }

  for (const [index, argument] of call.arguments.entries()) {
    if (functionName === "cva" && index > 0) {
      collectCvaConfigClassNames(argument, result);
    } else {
      collectClassNames(argument, bucket, result);
    }
  }
};

const collectBinaryClassNames = (
  expression: BinaryExpression,
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  const operator = expression.operatorToken.kind;
  const branchBucket = bucket === "possible" ? "possible" : "conditional";

  if (operator === SyntaxKind.PlusToken) {
    collectConcatenatedClassNames(
      getConcatenationParts(expression),
      bucket,
      result
    );
    return;
  }

  if (operator === SyntaxKind.AmpersandAmpersandToken) {
    collectClassNames(expression.right, branchBucket, result);
    return;
  }

  if (
    operator === SyntaxKind.BarBarToken ||
    operator === SyntaxKind.QuestionQuestionToken
  ) {
    collectClassNames(expression.left, branchBucket, result);
    collectClassNames(expression.right, branchBucket, result);
    return;
  }

  result.isDynamic = true;
  collectPossibleClassNames(expression, result);
};

const collectReturnedClassNames = (
  node: Node,
  result: StaticClassNames
): void => {
  if (isReturnStatement(node)) {
    if (node.expression) {
      collectClassNames(node.expression, "conditional", result);
    }
    return;
  }

  if (isFunctionOwner(node)) {
    return;
  }

  forEachChild(node, (child) => collectReturnedClassNames(child, result));
};

const collectFunctionClassNames = (
  fn: ArrowFunction | FunctionExpression,
  result: StaticClassNames
): void => {
  result.isDynamic = true;

  if (isBlock(fn.body)) {
    forEachChild(fn.body, (child) => collectReturnedClassNames(child, result));
    return;
  }

  collectClassNames(fn.body, "conditional", result);
};

const isEmptyClassValue = (expression: Expression): boolean =>
  expression.kind === SyntaxKind.FalseKeyword ||
  expression.kind === SyntaxKind.NullKeyword ||
  expression.kind === SyntaxKind.TrueKeyword ||
  (isIdentifier(expression) && expression.text === "undefined");

const collectClassNames = (
  expression: Expression,
  bucket: ClassBucket,
  result: StaticClassNames
): void => {
  const current = unwrapClassExpression(expression);

  if (isEmptyClassValue(current)) {
    return;
  }

  if (
    isStringLiteral(current) ||
    isNoSubstitutionTemplateLiteral(current) ||
    isTemplateExpression(current)
  ) {
    collectConcatenatedClassNames(
      getConcatenationParts(current),
      bucket,
      result
    );
    return;
  }

  if (isConditionalExpression(current)) {
    const branchBucket = bucket === "possible" ? "possible" : "conditional";
    collectClassNames(current.whenTrue, branchBucket, result);
    collectClassNames(current.whenFalse, branchBucket, result);
    return;
  }

  if (isBinaryExpression(current)) {
    collectBinaryClassNames(current, bucket, result);
    return;
  }

  if (isArrayLiteralExpression(current)) {
    for (const element of current.elements) {
      if (isSpreadElement(element)) {
        result.isDynamic = true;
      } else {
        collectClassNames(element, bucket, result);
      }
    }
    return;
  }

  if (isObjectLiteralExpression(current)) {
    collectObjectClassNames(current, bucket, result);
    return;
  }

  if (isCallExpression(current)) {
    collectCallClassNames(current, bucket, result);
    return;
  }

  if (isArrowFunction(current) || isFunctionExpression(current)) {
    collectFunctionClassNames(current, result);
    return;
  }

  result.isDynamic = true;
  collectPossibleClassNames(current, result);
};

const getStaticClassNames = (node: JsxOpeningLikeElement): StaticClassNames => {
  const result: StaticClassNames = {
    always: [],
    conditional: [],
    isDynamic: false,
    possible: [],
  };

  for (const property of node.attributes.properties) {
    if (
      !(
        isJsxAttribute(property) &&
        CLASS_NAME_ATTRIBUTES.includes(property.name.getText()) &&
        property.initializer
      )
    ) {
      continue;
    }

    if (isStringLiteral(property.initializer)) {
      addClassTokens(
        property.initializer.text.split(CLASS_TOKEN_SEPARATOR_PATTERN),
        "always",
        result
      );
    } else if (
      isJsxExpression(property.initializer) &&
      property.initializer.expression
    ) {
      collectClassNames(property.initializer.expression, "always", result);
    } else {
      result.isDynamic = true;
    }

    return result;
  }

  return result;
};

const getTextAttributeState = (
  node: JsxOpeningLikeElement,
  name: string,
  resolveExpression?: TextExpressionResolver
): EvidenceState => {
  const attribute = getJsxAttributeValue(node, name);

  if (attribute.kind === "dynamic") {
    if (resolveExpression) {
      for (const property of node.attributes.properties) {
        if (
          isJsxAttribute(property) &&
          property.name.getText() === name &&
          property.initializer &&
          isJsxExpression(property.initializer) &&
          property.initializer.expression
        ) {
          return resolveExpression(property.initializer.expression);
        }
      }
    }

    return "unknown";
  }

  if (attribute.kind === "static" && typeof attribute.value === "string") {
    return attribute.value.trim().length > 0 ? "valid" : "invalid";
  }

  return "invalid";
};

const hasJsxAttribute = (node: JsxOpeningLikeElement, name: string): boolean =>
  getJsxAttribute(node, name) !== null;

const hasJsxSpreadAttribute = (node: JsxOpeningLikeElement): boolean =>
  node.attributes.properties.some((property) => isJsxSpreadAttribute(property));

/**
 * True when `name` is not written on the element but a spread such as
 * `{...props}` could still supply it. Rules report this as advisory instead of
 * a definite failure because the spread value cannot be verified statically.
 */
const mayReceiveJsxAttributeFromSpread = (
  node: JsxOpeningLikeElement,
  name: string
): boolean =>
  getJsxAttributeValue(node, name).kind === "absent" &&
  hasJsxSpreadAttribute(node);

const getLineNumber = (file: ParsedSourceFile, node: Node): number =>
  file.sourceFile.getLineAndCharacterOfPosition(node.getStart(file.sourceFile))
    .line + 1;

/**
 * Returned from a `walkNodes` visitor to skip the visited node's descendants.
 */
const WALK_SKIP_CHILDREN: unique symbol = Symbol("walkNodes.skipChildren");
/**
 * Returned from a `walkNodes` visitor to end the whole walk immediately.
 */
const WALK_STOP: unique symbol = Symbol("walkNodes.stop");

type WalkControl = typeof WALK_SKIP_CHILDREN | typeof WALK_STOP;

/**
 * Visits `root` and its descendants in pre-order, in `forEachChild` order.
 *
 * The walk is iterative, so arbitrarily deep trees cannot overflow the call
 * stack. `ancestors` (root first, nearest parent last) is a single array that
 * is mutated as the walk proceeds: it is only valid during the visitor call.
 * Visitors must not mutate it and must copy it (`[...ancestors]`) before
 * retaining it beyond the callback.
 *
 * Returning `WALK_SKIP_CHILDREN` or `WALK_STOP` from the visitor controls the
 * walk; any other return value is ignored and the walk continues.
 */
const walkNodes = (
  root: Node,
  visitor: (node: Node, ancestors: Node[]) => unknown,
  initialAncestors: readonly Node[] = []
): void => {
  const ancestors: Node[] = [...initialAncestors];
  const nodeStack: Node[] = [root];
  const depthStack: number[] = [ancestors.length];
  let childDepth = 0;
  // Must not return a truthy value: `forEachChild` stops at the first one.
  const pushChild = (child: Node): void => {
    nodeStack.push(child);
    depthStack.push(childDepth);
  };

  while (nodeStack.length > 0) {
    const node = nodeStack.pop() as Node;
    const depth = depthStack.pop() as number;

    while (ancestors.length > depth) {
      ancestors.pop();
    }

    const control = visitor(node, ancestors);

    if (control === WALK_STOP) {
      return;
    }

    if (control === WALK_SKIP_CHILDREN) {
      continue;
    }

    ancestors.push(node);
    childDepth = depth + 1;
    const firstChildIndex = nodeStack.length;
    forEachChild(node, pushChild);

    // Children were pushed in source order; reverse them so the first child
    // is popped (visited) first. Depths are all equal, so only nodes move.
    for (
      let left = firstChildIndex, right = nodeStack.length - 1;
      left < right;
      left += 1, right -= 1
    ) {
      const leftNode = nodeStack[left] as Node;
      nodeStack[left] = nodeStack[right] as Node;
      nodeStack[right] = leftNode;
    }
  }
};

const visitJsxNodes = (
  files: ParsedSourceFile[],
  visitor: (visit: JsxNodeVisit) => void
): void => {
  for (const file of files) {
    walkNodes(file.sourceFile, (node, ancestors) => {
      if (isJsxElement(node)) {
        visitor({ ancestors, file, node });
      }

      if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
        visitor({ ancestors, file, node });
      }
    });
  }
};

/**
 * Returns the node to start a walk from when only nodes lying within
 * `[start, end]` (by `getStart()` and `getEnd()`) matter. The node returned
 * is the deepest one whose subtree contains every such node of non-zero
 * width, in the same relative order as a walk from the file root. Walking it
 * with the same range filter therefore gives the same results as walking the
 * whole file.
 */
const getRangeWalkRoot = (
  sourceFile: SourceFile,
  start: number,
  end: number
): Node => {
  let current: Node = sourceFile;

  // Stop once the current node is itself inside the range: descending further
  // would skip it.
  while (current.getStart(sourceFile) < start || current.getEnd() > end) {
    const container = forEachChild(current, (child) =>
      child.pos <= start && child.end >= end ? child : undefined
    );

    if (!container) {
      return current;
    }

    current = container;
  }

  return current;
};

const isFunctionValue = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node);

const appendToIndex = <Value>(
  index: Map<string, Value[]>,
  name: string,
  value: Value
): void => {
  const values = index.get(name);

  if (values) {
    values.push(value);
  } else {
    index.set(name, [value]);
  }
};

/**
 * Per-file index of named function and variable declarations, built with one
 * walk and cached for the lifetime of the AST.
 */
const getDeclarationIndex = (sourceFile: SourceFile): DeclarationIndex => {
  const cachedIndex = declarationIndexCache.get(sourceFile);

  if (cachedIndex) {
    return cachedIndex;
  }

  const index: DeclarationIndex = {
    functions: new Map(),
    variables: new Map(),
  };

  walkNodes(sourceFile, (node) => {
    if (isFunctionDeclaration(node)) {
      if (node.name) {
        appendToIndex(index.functions, node.name.text, {
          bindingStart: null,
          node,
        });
      }

      return;
    }

    if (
      !(
        isVariableDeclaration(node) &&
        isIdentifier(node.name) &&
        node.initializer
      )
    ) {
      return;
    }

    appendToIndex(index.variables, node.name.text, node);

    if (isFunctionValue(node.initializer)) {
      appendToIndex(index.functions, node.name.text, {
        bindingStart: node.getStart(sourceFile),
        node: node.initializer,
      });
    }
  });

  declarationIndexCache.set(sourceFile, index);
  return index;
};

const NO_FUNCTION_DECLARATIONS: readonly NamedFunctionDeclaration[] = [];
const NO_VARIABLE_DECLARATIONS: readonly VariableDeclaration[] = [];

/**
 * Function declarations and function-initialized variables named `name`, in
 * source walk order.
 */
const getNamedFunctionDeclarations = (
  sourceFile: SourceFile,
  name: string
): readonly NamedFunctionDeclaration[] =>
  getDeclarationIndex(sourceFile).functions.get(name) ??
  NO_FUNCTION_DECLARATIONS;

/**
 * Identifier-named variable declarations with an initializer named `name`, in
 * source walk order.
 */
const getNamedVariableDeclarations = (
  sourceFile: SourceFile,
  name: string
): readonly VariableDeclaration[] =>
  getDeclarationIndex(sourceFile).variables.get(name) ??
  NO_VARIABLE_DECLARATIONS;

const resolveAccessibleTextExpression = (
  expression: Expression,
  resolveExpression?: TextExpressionResolver
): EvidenceState =>
  resolveExpression ? resolveExpression(expression) : "unknown";

const getChildAccessibleTextState = (
  child: JsxChild,
  resolveExpression?: TextExpressionResolver
): EvidenceState => {
  if (isJsxText(child)) {
    return child.getText().trim().length > 0 ? "valid" : "invalid";
  }

  if (isJsxExpression(child)) {
    const expression = child.expression;

    if (!expression) {
      return "invalid";
    }

    if (
      isStringLiteral(expression) ||
      isNoSubstitutionTemplateLiteral(expression)
    ) {
      return expression.text.trim().length > 0 ? "valid" : "invalid";
    }

    if (isNumericLiteral(expression)) {
      return "valid";
    }

    if (
      expression.kind === SyntaxKind.FalseKeyword ||
      expression.kind === SyntaxKind.NullKeyword ||
      expression.kind === SyntaxKind.TrueKeyword ||
      (isIdentifier(expression) && expression.text === "undefined")
    ) {
      return "invalid";
    }

    return resolveAccessibleTextExpression(expression, resolveExpression);
  }

  if (isJsxElement(child)) {
    return getAccessibleTextState(child.children, resolveExpression);
  }

  if (isJsxFragment(child)) {
    return getAccessibleTextState(child.children, resolveExpression);
  }

  return "invalid";
};

const getAccessibleTextState = (
  children: readonly JsxChild[],
  resolveExpression?: TextExpressionResolver
): EvidenceState => {
  let hasUnknownText = false;

  for (const child of children) {
    const state = getChildAccessibleTextState(child, resolveExpression);

    if (state === "valid") {
      return "valid";
    }

    if (state === "unknown") {
      hasUnknownText = true;
    }
  }

  return hasUnknownText ? "unknown" : "invalid";
};

const hasAccessibleText = (children: readonly JsxChild[]): boolean =>
  getAccessibleTextState(children) !== "invalid";

const childLooksVisual = (child: JsxChild): boolean => {
  if (isJsxElement(child)) {
    const tagName = getJsxTagName(child.openingElement);
    return Boolean(
      tagName &&
        (tagName === "svg" || UPPERCASE_COMPONENT_PATTERN.test(tagName))
    );
  }

  if (isJsxSelfClosingElement(child)) {
    const tagName = getJsxTagName(child);
    return Boolean(
      tagName &&
        (tagName === "svg" || UPPERCASE_COMPONENT_PATTERN.test(tagName))
    );
  }

  return false;
};

const hasVisualChild = (children: readonly JsxChild[]): boolean =>
  children.some((child) => childLooksVisual(child));

const getRenderedSlotChildren = (children: readonly JsxChild[]): JsxChild[] =>
  children.flatMap((child) => {
    if (isJsxFragment(child)) {
      return getRenderedSlotChildren(child.children);
    }

    const isEmpty =
      (isJsxText(child) && child.getText().trim().length === 0) ||
      (isJsxExpression(child) && !child.expression);

    return isEmpty ? [] : [child];
  });

/**
 * Returns the element that a static `asChild` slot (Radix `Slot`) merges its
 * props into: the single rendered child of an element with `asChild` or
 * `asChild={true}`. Returns null when `asChild` is absent or dynamic, or the
 * children are not exactly one element.
 */
const getAsChildSlottedElement = (
  node: JsxElement
): JsxElement | JsxSelfClosingElement | null => {
  const asChild = getJsxAttributeValue(node.openingElement, "asChild");

  if (!(asChild.kind === "static" && asChild.value === true)) {
    return null;
  }

  const renderedChildren = getRenderedSlotChildren(node.children);
  const slottedChild = renderedChildren[0];

  return renderedChildren.length === 1 &&
    slottedChild &&
    (isJsxElement(slottedChild) || isJsxSelfClosingElement(slottedChild))
    ? slottedChild
    : null;
};

const ancestorHasTagName = (ancestors: Node[], tagName: string): boolean =>
  ancestors.some(
    (ancestor) =>
      isJsxElement(ancestor) &&
      getJsxTagName(ancestor.openingElement) === tagName
  );

export type {
  EvidenceState,
  JsxAttributeValue,
  JsxNodeVisit,
  NamedFunctionDeclaration,
  ParsedSourceFile,
  SourceScope,
  StaticClassNames,
  TextExpressionResolver,
  WalkControl,
};
export {
  ancestorHasTagName,
  findOwnedSourceScopes,
  getAccessibleTextState,
  getAsChildSlottedElement,
  getJsxAttribute,
  getJsxAttributeIdentity,
  getJsxAttributeValue,
  getJsxOwnerKey,
  getJsxTagName,
  getLineNumber,
  getNamedFunctionDeclarations,
  getNamedVariableDeclarations,
  getNearestFunctionOwner,
  getOwnerScopedJsxAttributeIdentity,
  getParsedSourceFile,
  getRangeWalkRoot,
  getSourceScopeMatchLine,
  getStaticClassNames,
  getTextAttributeState,
  hasAccessibleText,
  hasJsxAttribute,
  hasJsxSpreadAttribute,
  hasVisualChild,
  isFunctionOwner,
  mayReceiveJsxAttributeFromSpread,
  parseProjectSourceFiles,
  visitJsxNodes,
  WALK_SKIP_CHILDREN,
  WALK_STOP,
  walkNodes,
};
