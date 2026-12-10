import {
  type Expression,
  isBinaryExpression,
  isConditionalExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxSelfClosingElement,
  isJsxSpreadAttribute,
  isObjectLiteralExpression,
  isStringLiteral,
  type JsxAttribute,
  type JsxElement,
  type JsxOpeningLikeElement,
  type JsxSelfClosingElement,
  type Node,
  SyntaxKind,
} from "typescript";
import { getJsxTagName, walkNodes } from "../../ast";
import { compareCodeUnits } from "../../deterministic-order";
import type { BoundaryCollector } from "./boundaries";
import type { IndexedFile } from "./files";
import { getLocationId } from "./paths";
import {
  classifyExpression,
  getNodePosition,
  getObjectEntries,
  getStaticValue,
  isFunctionLikeNode,
  unwrapExpression,
} from "./syntax";
import type { TagResolver, TagTarget } from "./tags";
import type {
  UiSdkAncestor,
  UiSdkAttribute,
  UiSdkAttributeValue,
  UiSdkElementOrigin,
  UiSdkMark,
  UiSdkMarkValue,
  UiSdkNativeControl,
  UiSdkNativeTag,
  UiSdkPartInstance,
  UiSdkPlacedElement,
  UiSdkRenderProp,
  UiSdkRoleElement,
  UiSdkRouterLink,
  UiSdkSpread,
  UiSdkStaticValue,
} from "./types";

const MARK_PREFIX = "data-agent-";
const KNOWN_MARKS = new Set([
  "data-agent-confirm",
  "data-agent-hidden",
  "data-agent-secret",
]);
const INTRINSIC_TAG_PATTERN = /^[a-z][\w-]*$/;
const NATIVE_TAGS = new Set<string>([
  "a",
  "button",
  "input",
  "select",
  "textarea",
]);

type JsxElementNode = JsxElement | JsxSelfClosingElement;

interface ElementWalkOptions {
  readonly boundaries: BoundaryCollector;
  readonly collectMarks: boolean;
  readonly collectRoles: boolean;
  readonly file: IndexedFile;
  /** Local names of framework `Link` components, mapped to their module. */
  readonly links: ReadonlyMap<string, string>;
  /** Set when native controls and router links in this file are indexed. */
  readonly nativeOrigin: UiSdkElementOrigin | null;
  readonly tags: TagResolver | null;
}

interface ElementWalkResult {
  readonly instances: UiSdkPartInstance[];
  readonly marks: UiSdkMark[];
  readonly nativeControls: UiSdkNativeControl[];
  readonly roleElements: UiSdkRoleElement[];
  readonly routerLinks: UiSdkRouterLink[];
}

interface ElementFacts {
  readonly attributes: UiSdkAttribute[];
  readonly marks: {
    name: string;
    node: Node;
    spread: UiSdkSpread | null;
    value: UiSdkMarkValue;
  }[];
  readonly spreads: UiSdkSpread[];
}

interface SpreadObjects {
  readonly conditional: boolean;
  readonly objects: Expression[];
  readonly readable: boolean;
}

const EMPTY_SPREAD: SpreadObjects = {
  conditional: false,
  objects: [],
  readable: true,
};

const isEmptyValue = (expression: Expression): boolean => {
  const value = getStaticValue(expression);
  return value !== null && !value.value;
};

const mergeSpreads = (
  left: SpreadObjects,
  right: SpreadObjects,
  conditional: boolean
): SpreadObjects => ({
  conditional: conditional || left.conditional || right.conditional,
  objects: [...left.objects, ...right.objects],
  readable: left.readable && right.readable,
});

/** The object literals a spread expression can produce. */
const getSpreadObjects = (expression: Expression): SpreadObjects => {
  const unwrapped = unwrapExpression(expression);

  if (isObjectLiteralExpression(unwrapped)) {
    return { conditional: false, objects: [unwrapped], readable: true };
  }

  if (isEmptyValue(unwrapped)) {
    return { ...EMPTY_SPREAD, conditional: true };
  }

  if (isConditionalExpression(unwrapped)) {
    return mergeSpreads(
      getSpreadObjects(unwrapped.whenTrue),
      getSpreadObjects(unwrapped.whenFalse),
      true
    );
  }

  if (
    isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === SyntaxKind.AmpersandAmpersandToken
  ) {
    return { ...getSpreadObjects(unwrapped.right), conditional: true };
  }

  if (
    isBinaryExpression(unwrapped) &&
    (unwrapped.operatorToken.kind === SyntaxKind.BarBarToken ||
      unwrapped.operatorToken.kind === SyntaxKind.QuestionQuestionToken)
  ) {
    return mergeSpreads(
      getSpreadObjects(unwrapped.left),
      getSpreadObjects(unwrapped.right),
      true
    );
  }

  return { conditional: false, objects: [], readable: false };
};

const getSpreadKeys = (spread: SpreadObjects): string[] | null => {
  if (!spread.readable) {
    return null;
  }

  const keys = new Set<string>();

  for (const object of spread.objects) {
    if (!isObjectLiteralExpression(object)) {
      return null;
    }

    for (const entry of getObjectEntries(object)) {
      if (entry.name === null) {
        return null;
      }
      keys.add(entry.name);
    }
  }

  return [...keys];
};

const readExpressionValue = (expression: Expression): UiSdkAttributeValue => {
  const value = getStaticValue(expression);
  return value
    ? { kind: "static", value: value.value }
    : { expression: classifyExpression(expression), kind: "dynamic" };
};

const getAttributeExpression = (attribute: JsxAttribute): Expression | null => {
  const { initializer } = attribute;

  if (!initializer) {
    return null;
  }

  if (isJsxExpression(initializer)) {
    return initializer.expression ?? null;
  }

  return initializer as Expression;
};

const readAttributeValue = (attribute: JsxAttribute): UiSdkAttributeValue => {
  const { initializer } = attribute;

  if (!initializer) {
    return { kind: "static", value: true };
  }

  if (isStringLiteral(initializer)) {
    return { kind: "static", value: initializer.text };
  }

  const expression = getAttributeExpression(attribute);
  return expression
    ? readExpressionValue(expression)
    : { kind: "static", value: undefined };
};

const getStaticBranches = (
  expression: Expression
): UiSdkStaticValue[] | null => {
  const unwrapped = unwrapExpression(expression);

  if (!isConditionalExpression(unwrapped)) {
    const value = getStaticValue(unwrapped);
    return value ? [value.value] : null;
  }

  const whenTrue = getStaticBranches(unwrapped.whenTrue);
  const whenFalse = getStaticBranches(unwrapped.whenFalse);
  return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : null;
};

const readMarkExpression = (expression: Expression | null): UiSdkMarkValue => {
  if (!expression) {
    return { kind: "static", value: undefined };
  }

  const value = readExpressionValue(expression);

  if (value.kind === "static") {
    return value;
  }

  if (value.expression === "conditional") {
    return { branches: getStaticBranches(expression), kind: "conditional" };
  }

  return value.expression === "template"
    ? { kind: "template" }
    : { kind: "expression" };
};

const readMarkValue = (attribute: JsxAttribute): UiSdkMarkValue => {
  const { initializer } = attribute;

  if (!initializer) {
    return { kind: "attribute-only" };
  }

  if (isStringLiteral(initializer)) {
    return { kind: "static", value: initializer.text };
  }

  return readMarkExpression(getAttributeExpression(attribute));
};

const readSpreadMarks = (
  spread: UiSdkSpread,
  objects: readonly Expression[],
  marks: ElementFacts["marks"]
): void => {
  for (const object of objects) {
    if (!isObjectLiteralExpression(object)) {
      continue;
    }

    for (const entry of getObjectEntries(object)) {
      if (entry.name?.startsWith(MARK_PREFIX)) {
        const value = isIdentifier(entry.value)
          ? ({ kind: "expression" } as const)
          : readMarkExpression(entry.value as Expression);
        marks.push({ name: entry.name, node: entry.node, spread, value });
      }
    }
  }
};

const readElementFacts = (opening: JsxOpeningLikeElement): ElementFacts => {
  const facts: ElementFacts = { attributes: [], marks: [], spreads: [] };

  opening.attributes.properties.forEach((property, position) => {
    if (isJsxSpreadAttribute(property)) {
      const objects = getSpreadObjects(property.expression);
      const spread: UiSdkSpread = {
        ast: { spread: property },
        conditional: objects.conditional,
        keys: getSpreadKeys(objects),
        position,
      };
      facts.spreads.push(spread);
      readSpreadMarks(spread, objects.objects, facts.marks);
      return;
    }

    if (!isJsxAttribute(property)) {
      return;
    }

    const name = property.name.getText();
    facts.attributes.push({
      ast: { attribute: property },
      name,
      position,
      value: readAttributeValue(property),
    });

    if (name.startsWith(MARK_PREFIX)) {
      facts.marks.push({
        name,
        node: property,
        spread: null,
        value: readMarkValue(property),
      });
    }
  });

  return facts;
};

const getOpening = (element: JsxElementNode): JsxOpeningLikeElement =>
  isJsxElement(element) ? element.openingElement : element;

const getRenderTagName = (expression: Expression): string | null => {
  const unwrapped = unwrapExpression(expression);

  if (isJsxElement(unwrapped) || isJsxSelfClosingElement(unwrapped)) {
    return getJsxTagName(getOpening(unwrapped));
  }

  return null;
};

const readRenderProp = (
  attributes: readonly UiSdkAttribute[]
): UiSdkRenderProp => {
  const render = attributes.find((attribute) => attribute.name === "render");

  if (!render) {
    return { kind: "absent" };
  }

  const expression = getAttributeExpression(render.ast.attribute);

  if (!expression || isStringLiteral(expression)) {
    return { kind: "other" };
  }

  const tagName = getRenderTagName(expression);

  if (tagName !== null) {
    return { kind: "element", tagName };
  }

  return isFunctionLikeNode(unwrapExpression(expression))
    ? { kind: "function" }
    : { kind: "other" };
};

const hasFunctionChildren = (
  element: JsxElementNode,
  attributes: readonly UiSdkAttribute[]
): boolean => {
  const childrenProp = attributes.find(
    (attribute) => attribute.name === "children"
  );

  if (
    childrenProp?.value.kind === "dynamic" &&
    childrenProp.value.expression === "function"
  ) {
    return true;
  }

  return (
    isJsxElement(element) &&
    element.children.some(
      (child) =>
        isJsxExpression(child) &&
        child.expression !== undefined &&
        isFunctionLikeNode(unwrapExpression(child.expression))
    )
  );
};

/** What the enclosing JSX elements say about the visited element. */
interface AncestorFacts {
  readonly ancestors: UiSdkAncestor[];
  readonly marks: string[];
  readonly renderOf: string | null;
}

interface WalkState {
  readonly instancesByOpening: Map<JsxOpeningLikeElement, UiSdkPartInstance>;
  readonly marksByElement: Map<Node, readonly string[]>;
}

const getRenderOwner = (
  ancestors: readonly Node[],
  state: WalkState
): string | null => {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index] as Node;

    if (isJsxAttribute(ancestor)) {
      const owner = ancestor.parent.parent;
      return ancestor.name.getText() === "render"
        ? (state.instancesByOpening.get(owner)?.id ?? null)
        : null;
    }
  }

  return null;
};

const readAncestorFacts = (
  ancestors: readonly Node[],
  state: WalkState
): AncestorFacts => {
  const partAncestors: UiSdkAncestor[] = [];
  const marks = new Set<string>();

  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index] as Node;

    if (!isJsxElement(ancestor)) {
      continue;
    }

    // An element in a part's own props (its `render` element) isn't inside
    // the part; `renderOf` reports that relation instead.
    const inOwnProps = ancestors[index + 1] === ancestor.openingElement;
    const instance = inOwnProps
      ? null
      : state.instancesByOpening.get(ancestor.openingElement);
    if (instance) {
      partAncestors.push({
        entry: instance.entry,
        id: instance.id,
        part: instance.part,
        partsMap: instance.partsMap,
      });
    }

    for (const mark of state.marksByElement.get(ancestor) ?? []) {
      marks.add(mark);
    }
  }

  return {
    ancestors: partAncestors,
    marks: [...marks].sort(compareCodeUnits),
    renderOf: getRenderOwner(ancestors, state),
  };
};

const getLocation = (
  file: IndexedFile,
  node: Node
): { column: number; file: string; line: number } => {
  const position = getNodePosition(file.sourceFile, node);
  return { column: position.column, file: file.path, line: position.line };
};

const isNativeControl = (
  tagName: string,
  attributes: readonly UiSdkAttribute[]
): tagName is UiSdkNativeTag =>
  NATIVE_TAGS.has(tagName) &&
  (tagName !== "a" ||
    attributes.some((attribute) => attribute.name === "href"));

const reportSpreadBoundaries = (
  options: ElementWalkOptions,
  facts: ElementFacts,
  tagName: string
): void => {
  for (const spread of facts.spreads) {
    if (spread.keys === null) {
      options.boundaries.add(
        options.file,
        spread.ast.spread,
        "unresolvable-spread",
        `<${tagName}>`
      );
    }
  }
};

interface VisitedElement {
  readonly ancestorFacts: AncestorFacts | null;
  readonly facts: ElementFacts;
  readonly id: string;
  readonly location: { column: number; file: string; line: number };
  readonly node: JsxElementNode;
  readonly opening: JsxOpeningLikeElement;
  readonly tagName: string;
}

interface WalkContext {
  readonly result: ElementWalkResult;
  readonly state: WalkState;
}

const recordPartTarget = (
  options: ElementWalkOptions,
  visited: VisitedElement,
  target: TagTarget,
  context: WalkContext
): string | null => {
  const { boundaries, file } = options;
  const { ancestorFacts, facts, node, opening, tagName } = visited;

  if (target?.kind === "computed") {
    boundaries.add(file, node, "computed-part-name", `<${tagName}>`);
    return null;
  }

  if (target?.kind === "unknown-part") {
    boundaries.add(file, node, "unknown-part", `<${tagName}>`);
    return null;
  }

  if (!(target?.kind === "part" && ancestorFacts)) {
    return null;
  }

  const instance: UiSdkPartInstance = {
    ...visited.location,
    ...target.ref,
    ancestorMarks: ancestorFacts.marks,
    ancestors: ancestorFacts.ancestors,
    ast: { element: node, opening },
    attributes: facts.attributes,
    childrenFunction: hasFunctionChildren(node, facts.attributes),
    id: visited.id,
    render: readRenderProp(facts.attributes),
    resolution: target.resolution,
    spreads: facts.spreads,
    tagName,
  };
  context.state.instancesByOpening.set(opening, instance);
  context.result.instances.push(instance);
  reportSpreadBoundaries(options, facts, tagName);
  return instance.id;
};

const toPlacedElement = (
  visited: VisitedElement,
  ancestorFacts: AncestorFacts
): UiSdkPlacedElement => ({
  ...visited.location,
  ancestorMarks: ancestorFacts.marks,
  ast: { opening: visited.opening },
  attributes: visited.facts.attributes,
  insidePart: ancestorFacts.ancestors[0]?.id ?? null,
  renderOf: ancestorFacts.renderOf,
  spreads: visited.facts.spreads,
  tagName: visited.tagName,
});

const recordPlacedElements = (
  options: ElementWalkOptions,
  visited: VisitedElement,
  result: ElementWalkResult
): void => {
  const { ancestorFacts, facts, tagName } = visited;
  const origin = options.nativeOrigin;

  if (!ancestorFacts) {
    return;
  }

  if (origin && isNativeControl(tagName, facts.attributes)) {
    result.nativeControls.push({
      ...toPlacedElement(visited, ancestorFacts),
      origin,
      tag: tagName,
    });
  }

  const linkSpecifier = origin ? options.links.get(tagName) : undefined;
  if (origin && linkSpecifier) {
    result.routerLinks.push({
      ...toPlacedElement(visited, ancestorFacts),
      origin,
      specifier: linkSpecifier,
    });
  }

  const role = getRoleAttribute(options, visited);
  if (role) {
    result.roleElements.push({
      ...toPlacedElement(visited, ancestorFacts),
      role: role.value,
    });
  }
};

/** The `role` attribute of an intrinsic element, when roles are indexed. */
const getRoleAttribute = (
  options: ElementWalkOptions,
  visited: VisitedElement
): UiSdkAttribute | null =>
  options.collectRoles && INTRINSIC_TAG_PATTERN.test(visited.tagName)
    ? (visited.facts.attributes.find(
        (attribute) => attribute.name === "role"
      ) ?? null)
    : null;

const recordMarks = (
  file: IndexedFile,
  visited: VisitedElement,
  partInstance: string | null,
  context: WalkContext
): void => {
  const { marks } = visited.facts;
  context.state.marksByElement.set(visited.node, [
    ...new Set(marks.map((mark) => mark.name)),
  ]);

  for (const mark of marks) {
    context.result.marks.push({
      ...getLocation(file, mark.node),
      ast: { node: mark.node },
      conditional: mark.spread?.conditional ?? false,
      known: KNOWN_MARKS.has(mark.name),
      name: mark.name,
      partInstance,
      tagName: visited.tagName,
      value: mark.value,
      via: mark.spread ? "spread" : "attribute",
    });
  }
};

/**
 * One walk over a file's JSX, recording UI SDK part instances, `data-agent-*`
 * marks and native controls together, so ancestor facts are shared.
 */
const walkFileElements = (options: ElementWalkOptions): ElementWalkResult => {
  const { file, nativeOrigin, tags } = options;
  const result: ElementWalkResult = {
    instances: [],
    marks: [],
    nativeControls: [],
    roleElements: [],
    routerLinks: [],
  };
  const state: WalkState = {
    instancesByOpening: new Map(),
    marksByElement: new Map(),
  };
  const context: WalkContext = { result, state };

  walkNodes(file.sourceFile, (node, ancestors) => {
    if (!(isJsxElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const opening = getOpening(node);
    const tagName = getJsxTagName(opening) ?? "";
    const target = tags?.resolve(tagName) ?? null;
    const isPlaced =
      (nativeOrigin !== null &&
        (NATIVE_TAGS.has(tagName) || options.links.has(tagName))) ||
      (options.collectRoles && INTRINSIC_TAG_PATTERN.test(tagName));

    if (!(target || isPlaced || options.collectMarks)) {
      return;
    }

    const facts = readElementFacts(opening);
    const location = getLocation(file, node);
    const needsAncestors =
      target?.kind === "part" || isPlaced || facts.marks.length > 0;
    const visited: VisitedElement = {
      ancestorFacts: needsAncestors
        ? readAncestorFacts(ancestors, state)
        : null,
      facts,
      id: getLocationId(location),
      location,
      node,
      opening,
      tagName,
    };
    const partInstance = recordPartTarget(options, visited, target, context);
    recordPlacedElements(options, visited, result);

    if (options.collectMarks && facts.marks.length > 0) {
      recordMarks(file, visited, partInstance, context);
    }
  });

  return result;
};

const HTML_MARK_PATTERN =
  /\s(data-agent-[\w-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

/** `data-agent-*` attributes in an HTML template, read as text. */
const collectHtmlMarks = (filePath: string, content: string): UiSdkMark[] => {
  const marks: UiSdkMark[] = [];

  for (const match of content.matchAll(HTML_MARK_PATTERN)) {
    const name = match[1] ?? "";
    const offset = (match.index ?? 0) + 1;
    const before = content.slice(0, offset);
    const line = before.split("\n").length;
    const column = offset - before.lastIndexOf("\n");
    const raw = match[2] ?? match[3] ?? match[4];

    marks.push({
      ast: { node: null },
      column,
      conditional: false,
      file: filePath,
      known: KNOWN_MARKS.has(name),
      line,
      name,
      partInstance: null,
      tagName: null,
      value:
        raw === undefined
          ? { kind: "attribute-only" }
          : { kind: "static", value: raw },
      via: "html",
    });
  }

  return marks;
};

export type { ElementWalkResult };
export { collectHtmlMarks, MARK_PREFIX, walkFileElements };
