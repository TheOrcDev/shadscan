import {
  type Expression,
  isCallExpression,
  isElementAccessExpression,
  isIdentifier,
  isJsxElement,
  isJsxExpression,
  isNonNullExpression,
  isObjectBindingPattern,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isVariableDeclaration,
  type Node,
  type VariableDeclaration,
} from "typescript";
import {
  getJsxTagName,
  getLineNumber,
  type ParsedSourceFile,
  parseProjectSourceFiles,
  walkNodes,
} from "../ast";
import type { AuditRule } from "../audit";
import { createNamePatternCache } from "./name-pattern-cache";
import { fail, notApplicable, pass } from "./rule-result";

const QUERY_COLLECTION_PATTERN = /\b(?:useQuery|useInfiniteQuery)\s*\(/i;
/** Receiver names that read as a rendered data collection. */
const COLLECTION_NAME_LIST = [
  "comments",
  "customers",
  "data",
  "invoices",
  "items",
  "messages",
  "notifications",
  "orders",
  "posts",
  "products",
  "projects",
  "records",
  "results",
  "rows",
  "tasks",
  "todos",
  "transactions",
  "users",
];
const COLLECTION_NAME_SOURCE = COLLECTION_NAME_LIST.join("|");
const EMPTY_STATE_PATTERN = new RegExp(
  [
    "<(?:Empty|\\w*EmptyState)(?:\\s|>)",
    `\\b(?:${COLLECTION_NAME_SOURCE})\\??\\.length\\s*===?\\s*0`,
    `!\\s*(?:${COLLECTION_NAME_SOURCE})\\??\\.length`,
    `\\b(?:No|Nothing)\\s+(?:here|yet|found|available|to show|${COLLECTION_NAME_SOURCE})\\b`,
  ].join("|"),
  "i"
);
const GENERATED_UI_PATH_PATTERN = /[/\\]components[/\\]ui[/\\]/;
const TOOLTIP_PATH_PATTERN = /(?:^|[/\\])tooltips?(?:[/\\]|[.-])/i;
const JSX_SOURCE_PATH_PATTERN = /\.[jt]sx$/i;
const JAVASCRIPT_SOURCE_PATH_PATTERN = /\.[cm]?js$/i;
const JSX_ELEMENT_PATTERN = /<[A-Za-z][\w.:-]*(?:\s|\/?>)/;
const CREATE_ELEMENT_PATTERN = /\b(?:React\.)?createElement\s*\(/;
const CREATE_ELEMENT_CALL_PATTERN = /^(?:React\.)?createElement$/;
const COLLECTION_NAMES = new Set(COLLECTION_NAME_LIST);
/**
 * Lists mapped inside navigation, menu, and option containers are link or
 * option sets, not data collections that need an empty state.
 */
const NAVIGATION_CONTAINER_PATTERN =
  /^(?:nav|select|Accordion|AccordionItem|Breadcrumb\w*|Command\w*|ContextMenu\w*|DropdownMenu\w*|Menubar\w*|NavigationMenu\w*|Pagination\w*|RadioGroup\w*|Select\w*|SidebarGroup\w*|SidebarMenu\w*|TabsList|ToggleGroup\w*)$/;
/** Content and layout regions: a list rendered inside one is page content. */
const CONTENT_BOUNDARY_PATTERN =
  /^(?:main|AccordionContent|CarouselContent|SidebarInset|SidebarProvider|TabsContent)$/;
const QUERY_HOOK_NAMES = new Set(["useInfiniteQuery", "useQuery"]);
const COLLECTION_METHOD_NAMES = new Set(["filter", "flatMap", "map"]);
const SVG_COLLECTION_CONTAINERS = new Set([
  "clipPath",
  "defs",
  "g",
  "mask",
  "pattern",
  "svg",
]);

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getStaticLocalCollectionPattern = createNamePatternCache(
  (name) =>
    new RegExp(
      `\\b(?:const|let|var)\\s+${escapeRegex(name)}(?:\\s*:[^=;]+)?\\s*=\\s*(?:\\[|Array\\.from\\s*\\()`,
      "i"
    )
);

const isStaticLocalCollection = (content: string, name: string): boolean =>
  getStaticLocalCollectionPattern(name).test(content);

const isUiSourceFile = (path: string, content: string): boolean =>
  JSX_SOURCE_PATH_PATTERN.test(path) ||
  (JAVASCRIPT_SOURCE_PATH_PATTERN.test(path) &&
    (JSX_ELEMENT_PATTERN.test(content) ||
      CREATE_ELEMENT_PATTERN.test(content)));

interface CollectionEvidence {
  line?: number;
}

/** A local name that holds a query's data, directly or as `name.data`. */
interface QueryDataBinding {
  name: string;
  viaDataProperty: boolean;
}

/**
 * Walks innermost-out so the nearest region wins: a list inside `<main>` or
 * `<TabsContent>` is content even when an outer shell is a nav or menu.
 */
const isInsideNavigationContainer = (ancestors: Node[]): boolean => {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const ancestor = ancestors[index];

    if (!(ancestor && isJsxElement(ancestor))) {
      continue;
    }

    const tagName = getJsxTagName(ancestor.openingElement) ?? "";

    if (CONTENT_BOUNDARY_PATTERN.test(tagName)) {
      return false;
    }

    if (NAVIGATION_CONTAINER_PATTERN.test(tagName)) {
      return true;
    }
  }

  return false;
};

const getRenderedCollectionMap = (
  file: ParsedSourceFile
): CollectionEvidence | null => {
  let evidence: CollectionEvidence | null = null;

  walkNodes(file.sourceFile, (node, ancestors) => {
    if (
      evidence ||
      !isCallExpression(node) ||
      !isPropertyAccessExpression(node.expression) ||
      node.expression.name.text !== "map" ||
      !isIdentifier(node.expression.expression) ||
      !COLLECTION_NAMES.has(node.expression.expression.text) ||
      isStaticLocalCollection(file.content, node.expression.expression.text) ||
      isInsideNavigationContainer(ancestors)
    ) {
      return;
    }

    const isRenderedByJsx = ancestors.some((ancestor) =>
      isJsxExpression(ancestor)
    );
    const isInsideSvgContainer = ancestors.some(
      (ancestor) =>
        isJsxElement(ancestor) &&
        SVG_COLLECTION_CONTAINERS.has(
          getJsxTagName(ancestor.openingElement) ?? ""
        )
    );
    const isRenderedByCreateElement = ancestors.some(
      (ancestor) =>
        isCallExpression(ancestor) &&
        CREATE_ELEMENT_CALL_PATTERN.test(ancestor.expression.getText())
    );

    if (
      !isInsideSvgContainer &&
      (isRenderedByJsx || isRenderedByCreateElement)
    ) {
      evidence = { line: getLineNumber(file, node) };
    }
  });

  return evidence;
};

const getQueryHookName = (node: Node): string | null => {
  if (!isCallExpression(node)) {
    return null;
  }

  const callee = node.expression;
  let name: string | null = null;

  if (isIdentifier(callee)) {
    name = callee.text;
  } else if (isPropertyAccessExpression(callee)) {
    // tRPC-style `api.posts.list.useQuery()`.
    name = callee.name.text;
  }

  return name && QUERY_HOOK_NAMES.has(name) ? name : null;
};

const getQueryDataBindings = (
  declaration: VariableDeclaration
): QueryDataBinding[] => {
  if (isIdentifier(declaration.name)) {
    return [{ name: declaration.name.text, viaDataProperty: true }];
  }

  if (!isObjectBindingPattern(declaration.name)) {
    return [];
  }

  return declaration.name.elements.flatMap((element) => {
    const propertyName = element.propertyName ?? element.name;

    return isIdentifier(propertyName) &&
      propertyName.text === "data" &&
      isIdentifier(element.name)
      ? [{ name: element.name.text, viaDataProperty: false }]
      : [];
  });
};

/** `query.data?.items.filter(fn)` becomes `["query", "data", "items", "filter"]`. */
const getReceiverPath = (expression: Expression): string[] | null => {
  const properties: string[] = [];
  let current: Expression = expression;

  while (!isIdentifier(current)) {
    if (isPropertyAccessExpression(current)) {
      properties.unshift(current.name.text);
      current = current.expression;
    } else if (
      isCallExpression(current) ||
      isElementAccessExpression(current) ||
      isNonNullExpression(current) ||
      isParenthesizedExpression(current)
    ) {
      current = current.expression;
    } else {
      return null;
    }
  }

  return [current.text, ...properties];
};

/** How many path segments name the query data itself, or null if unrelated. */
const getQueryDataDepth = (
  path: string[],
  bindings: QueryDataBinding[]
): number | null => {
  const binding = bindings.find((candidate) => candidate.name === path[0]);

  if (!binding) {
    return null;
  }

  if (!binding.viaDataProperty) {
    return 1;
  }

  return path[1] === "data" ? 2 : null;
};

/**
 * Whether query data is used as a collection: iterated with an array method,
 * or checked by `.length`. A single-record fetch such as
 * `const { data: user } = useQuery(...)` read as `user?.name` is not.
 */
const isCollectionShapedQueryUse = (
  node: Node,
  bindings: QueryDataBinding[]
): boolean => {
  if (!isPropertyAccessExpression(node)) {
    return false;
  }

  const path = getReceiverPath(node.expression);
  const depth = path ? getQueryDataDepth(path, bindings) : null;

  if (!path || depth === null) {
    return false;
  }

  if (node.name.text === "length") {
    return path.length === depth;
  }

  return (
    COLLECTION_METHOD_NAMES.has(node.name.text) &&
    isCallExpression(node.parent) &&
    node.parent.expression === node
  );
};

const getQueryCollectionEvidence = (
  file: ParsedSourceFile
): CollectionEvidence | null => {
  if (!QUERY_COLLECTION_PATTERN.test(file.content)) {
    return null;
  }

  const bindings: QueryDataBinding[] = [];
  let firstQueryLine: number | undefined;
  let hasInfiniteQuery = false;

  walkNodes(file.sourceFile, (node) => {
    const hookName = getQueryHookName(node);

    if (!hookName) {
      return;
    }

    firstQueryLine ??= getLineNumber(file, node);
    // Infinite queries page through a list by construction.
    hasInfiniteQuery ||= hookName === "useInfiniteQuery";

    if (isVariableDeclaration(node.parent)) {
      bindings.push(...getQueryDataBindings(node.parent));
    }
  });

  if (hasInfiniteQuery) {
    return { line: firstQueryLine };
  }

  if (bindings.length === 0) {
    return null;
  }

  let hasCollectionUse = false;

  walkNodes(file.sourceFile, (node) => {
    hasCollectionUse ||= isCollectionShapedQueryUse(node, bindings);
  });

  return hasCollectionUse ? { line: firstQueryLine } : null;
};

const getCollectionEvidence = (
  file: ParsedSourceFile
): CollectionEvidence | null =>
  getQueryCollectionEvidence(file) ?? getRenderedCollectionMap(file);

const emptyStatePresentRule: AuditRule = {
  adapters: ["core"],
  category: "states",
  confidence: "medium",
  description:
    "Checks recognizable data-backed collections for an explicit empty state.",
  id: "empty-state-present",
  maxScore: 4,
  run: async ({ project }) => {
    const files = await parseProjectSourceFiles(project);
    let collectionCount = 0;

    for (const file of files) {
      if (
        GENERATED_UI_PATH_PATTERN.test(file.filePath) ||
        TOOLTIP_PATH_PATTERN.test(file.filePath) ||
        !isUiSourceFile(file.filePath, file.content)
      ) {
        continue;
      }

      const collectionEvidence = getCollectionEvidence(file);

      if (!collectionEvidence) {
        continue;
      }

      collectionCount += 1;

      if (EMPTY_STATE_PATTERN.test(file.content)) {
        continue;
      }

      return fail(
        "Data-backed collection has no explicit empty state.",
        "Render a clear empty-state title or message, plus a useful next action when one exists.",
        {
          filePath: file.filePath,
          line: collectionEvidence.line,
          roast:
            "Your users found nothing, and then your app found nothing to say.",
        }
      );
    }

    if (collectionCount === 0) {
      return notApplicable("No recognizable data-backed collection was found.");
    }

    return pass(
      `All ${collectionCount} detected collection surfaces have empty states.`
    );
  },
  severity: "warning",
  title: "data collections have empty states",
};

export { emptyStatePresentRule };
