import path from "node:path";
import {
  createSourceFile,
  type Expression,
  type FunctionDeclaration,
  forEachChild,
  getModifiers,
  isArrayBindingPattern,
  isArrayLiteralExpression,
  isAsExpression,
  isBindingElement,
  isCallExpression,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isJsxText,
  isNamedExports,
  isNamedImports,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isSatisfiesExpression,
  isSpreadElement,
  isStringLiteral,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
  type JsxElement,
  type JsxOpeningLikeElement,
  type Node,
  NodeFlags,
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
  type VariableStatement,
} from "typescript";
import {
  findOwnedSourceScopes,
  getJsxAttributeValue,
  getJsxTagName,
  type SourceScope,
} from "../ast";
import type { AuditRule } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import {
  getProjectModuleResolver,
  type ProjectModuleResolver,
  resolveProjectModulePath,
} from "./module-resolution";
import { createNamePatternCache } from "./name-pattern-cache";
import {
  getResponsiveVisibility,
  isSmallScreenVisibility,
} from "./responsive-visibility";
import { fail, notApplicable, pass } from "./rule-result";
import {
  getProjectSourceFiles,
  getTextLineNumber,
  type SourceFile,
} from "./source-files";

interface StatePair {
  setterName: string;
  stateName: string;
}

interface TriggerCandidate {
  setters: Set<string>;
}

interface PanelCandidate {
  states: Set<string>;
}

interface ImportBinding {
  importedName: string;
  moduleName: string;
}

/** Component names that own a navigation scope, locally and as exported. */
interface NavigationOwnerNames {
  exported: Set<string>;
  local: Set<string>;
}

const NAVIGATION_PATTERN = /<(?:nav|NavigationMenu|Sidebar)(?:\s|>)/;
const MOBILE_PANEL_PATTERN = /<(?:SheetContent|DrawerContent|Sidebar)(?:\s|>)/;
const MOBILE_PANEL_CONTENT_PATTERN = /<(?:SheetContent|DrawerContent)(?:\s|>)/;
const MOBILE_PANEL_CONTENT_TAGS = ["SheetContent", "DrawerContent"];
const MOBILE_TRIGGER_PATTERN =
  /<(?:SheetTrigger|DrawerTrigger|SidebarTrigger)(?:\s|>)|aria-label=["'][^"']*(?:menu|navigation)[^"']*["']|<(?:Menu|MenuIcon)(?:\s|>)/i;
const RESPONSIVE_PATTERN =
  /(?:sm:hidden|md:hidden|lg:hidden|useIsMobile|openMobile|data-mobile)/;
const GENERATED_UI_PATH_PATTERN = /[/\\]components[/\\]ui[/\\]/;
const MENU_NAME_PATTERN = /(?:menu|navigation)/i;
const INTERACTIVE_TRIGGER_PATTERN = /(?:Button|Trigger)$/;
const DIRECT_MOBILE_LAYOUT_PATTERN =
  /(?:^|\s)(?:grid-cols-[1-4]|flex-wrap|overflow-x-(?:auto|scroll))(?:\s|$)/;
const COMPACT_PRIMARY_MOBILE_LAYOUT_PATTERN =
  /(?:^|\s)(?:flex|inline-flex)(?:\s|$)/;
const PRIMARY_NAVIGATION_LABEL_PATTERN = /^(?:main|primary)$/i;
const MAX_COMPACT_PRIMARY_LINKS = 3;
const SHADCN_SIDEBAR_IMPORT_PATTERN =
  /from\s+["'][^"']*\/components\/ui\/sidebar["']/;
const SHADCN_SIDEBAR_RUNTIME_FILE_PATTERN =
  /[/\\]components[/\\]ui[/\\]sidebar\.[cm]?[jt]sx?$/;
const SHADCN_SIDEBAR_RUNTIME_PATTERN =
  /useIsMobile\s*\([\s\S]*?openMobile[\s\S]*?<Sheet\b[\s\S]*?<SheetContent\b/;
const SHADCN_SIDEBAR_PROVIDER_PATTERN = /<SidebarProvider\b/;
const SHADCN_SIDEBAR_ELEMENT_PATTERN = /<Sidebar\b/;
const SHADCN_SIDEBAR_COMPOSITION_PATTERN = /<Sidebar\b[\s\S]*?<(?:a|Link)\b/;
const SIDEBAR_LINK_PATTERN = /<(?:a|Link)\b/;
const INTRINSIC_TAG_PATTERN = /^[a-z]/;
const SHADCN_SIDEBAR_TRIGGER_PATTERN = /<SidebarTrigger(?:\s|>)/;
const USE_SIDEBAR_PATTERN = /useSidebar\s*\(/;
const TOGGLE_SIDEBAR_PATTERN = /\btoggleSidebar\b/;
const SHADCN_SIDEBAR_HOOK_TRIGGER_PATTERN =
  /onClick\s*=\s*\{\s*toggleSidebar\s*\}/;
const NAVIGATION_TAGS = new Set(["NavigationMenu", "Sidebar", "nav"]);
const ACTIONABLE_LINK_TAGS = new Set(["Link", "NavigationMenuLink", "a"]);

const walkNodes = (
  node: Node,
  visitor: (node: Node, ancestors: Node[]) => void,
  ancestors: Node[] = []
): void => {
  visitor(node, ancestors);
  forEachChild(node, (child) => {
    walkNodes(child, visitor, [...ancestors, node]);
  });
};

const isUseStateCall = (expression: Expression): boolean => {
  if (!isCallExpression(expression)) {
    return false;
  }

  if (isIdentifier(expression.expression)) {
    return expression.expression.text === "useState";
  }

  return (
    isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === "useState"
  );
};

const getStatePairs = (
  sourceFile: import("typescript").SourceFile
): StatePair[] => {
  const pairs: StatePair[] = [];

  walkNodes(sourceFile, (node) => {
    if (
      !(
        isVariableDeclaration(node) &&
        isArrayBindingPattern(node.name) &&
        node.initializer &&
        isUseStateCall(node.initializer)
      )
    ) {
      return;
    }

    const stateElement = node.name.elements[0];
    const setterElement = node.name.elements[1];

    if (
      stateElement &&
      setterElement &&
      isBindingElement(stateElement) &&
      isBindingElement(setterElement) &&
      isIdentifier(stateElement.name) &&
      isIdentifier(setterElement.name)
    ) {
      pairs.push({
        setterName: setterElement.name.text,
        stateName: stateElement.name.text,
      });
    }
  });

  return pairs;
};

const getAttributeExpression = (
  node: JsxOpeningLikeElement,
  name: string
): Expression | null => {
  for (const property of node.attributes.properties) {
    if (!(isJsxAttribute(property) && property.name.getText() === name)) {
      continue;
    }

    const initializer = property.initializer;

    if (initializer && isJsxExpression(initializer) && initializer.expression) {
      return initializer.expression;
    }
  }

  return null;
};

const getCalledIdentifiers = (expression: Expression): Set<string> => {
  const identifiers = new Set<string>();

  walkNodes(expression, (node) => {
    if (isCallExpression(node) && isIdentifier(node.expression)) {
      identifiers.add(node.expression.text);
    }
  });

  return identifiers;
};

const getAccessibleText = (element: JsxElement): string => {
  const text: string[] = [];

  walkNodes(element, (node) => {
    if (isJsxText(node)) {
      text.push(node.text);
      return;
    }

    if (isStringLiteral(node) && isJsxExpression(node.parent)) {
      text.push(node.text);
    }
  });

  return text.join(" ").trim();
};

const hasAccessibleMenuName = (
  openingElement: JsxOpeningLikeElement,
  element: JsxElement | null
): boolean => {
  const label = getJsxAttributeValue(openingElement, "aria-label");

  if (
    label.kind === "static" &&
    typeof label.value === "string" &&
    MENU_NAME_PATTERN.test(label.value)
  ) {
    return true;
  }

  return Boolean(element && MENU_NAME_PATTERN.test(getAccessibleText(element)));
};

const isInteractiveTrigger = (node: JsxOpeningLikeElement): boolean => {
  const tagName = getJsxTagName(node);
  return Boolean(
    tagName &&
      (tagName === "button" || INTERACTIVE_TRIGGER_PATTERN.test(tagName))
  );
};

const getTriggerCandidate = (
  openingElement: JsxOpeningLikeElement,
  element: JsxElement | null,
  ancestors: Node[]
): TriggerCandidate | null => {
  const isAccessibleTrigger =
    isInteractiveTrigger(openingElement) &&
    hasAccessibleMenuName(openingElement, element);

  if (
    !(
      isAccessibleTrigger &&
      isSmallScreenVisibility(
        getResponsiveVisibility(openingElement, ancestors)
      )
    )
  ) {
    return null;
  }

  const onClick = getAttributeExpression(openingElement, "onClick");
  return onClick ? { setters: getCalledIdentifiers(onClick) } : null;
};

const getStateNamePattern = createNamePatternCache(
  (stateName) => new RegExp(`\\b${stateName}\\b`)
);

const getReferencedStateNames = (
  node: JsxOpeningLikeElement,
  statePairs: StatePair[]
): Set<string> => {
  const attributesText = node.attributes.getText();
  return new Set(
    statePairs
      .map((pair) => pair.stateName)
      .filter((stateName) =>
        getStateNamePattern(stateName).test(attributesText)
      )
  );
};

const hasNavigationAndLink = (element: JsxElement): boolean => {
  let hasNavigation = false;
  let hasLink = false;

  walkNodes(element, (node) => {
    if (!(isJsxElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const openingElement = isJsxElement(node) ? node.openingElement : node;
    const tagName = getJsxTagName(openingElement);

    if (tagName && NAVIGATION_TAGS.has(tagName)) {
      hasNavigation = true;
    }

    if (tagName && ACTIONABLE_LINK_TAGS.has(tagName)) {
      hasLink = true;
    }
  });

  return hasNavigation && hasLink;
};

const getPanelCandidate = (
  element: JsxElement,
  ancestors: Node[],
  statePairs: StatePair[]
): PanelCandidate | null => {
  const openingElement = element.openingElement;
  const states = getReferencedStateNames(openingElement, statePairs);

  if (
    states.size === 0 ||
    !hasNavigationAndLink(element) ||
    !isSmallScreenVisibility(getResponsiveVisibility(openingElement, ancestors))
  ) {
    return null;
  }

  return { states };
};

const hasCustomMobileNavigation = (scopeContent: string): boolean => {
  const sourceFile = createSourceFile(
    "navigation-scope.tsx",
    scopeContent,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  const statePairs = getStatePairs(sourceFile);

  if (statePairs.length === 0) {
    return false;
  }

  const triggers: TriggerCandidate[] = [];
  const panels: PanelCandidate[] = [];

  walkNodes(sourceFile, (node, ancestors) => {
    if (isJsxElement(node)) {
      const trigger = getTriggerCandidate(node.openingElement, node, ancestors);

      if (trigger) {
        triggers.push(trigger);
      }

      const panel = getPanelCandidate(node, ancestors, statePairs);

      if (panel) {
        panels.push(panel);
      }

      return;
    }

    if (isJsxSelfClosingElement(node)) {
      const trigger = getTriggerCandidate(node, null, ancestors);

      if (trigger) {
        triggers.push(trigger);
      }
    }
  });

  return statePairs.some((pair) =>
    triggers.some(
      (trigger) =>
        trigger.setters.has(pair.setterName) &&
        panels.some((panel) => panel.states.has(pair.stateName))
    )
  );
};

const hasPrimitiveMobileNavigation = (scopeContent: string): boolean =>
  MOBILE_PANEL_PATTERN.test(scopeContent) &&
  MOBILE_TRIGGER_PATTERN.test(scopeContent) &&
  RESPONSIVE_PATTERN.test(scopeContent);

const unwrapExpression = (expression: Expression): Expression => {
  let unwrappedExpression = expression;

  while (
    isAsExpression(unwrappedExpression) ||
    isParenthesizedExpression(unwrappedExpression) ||
    isSatisfiesExpression(unwrappedExpression)
  ) {
    unwrappedExpression = unwrappedExpression.expression;
  }

  return unwrappedExpression;
};

const getStaticArrayLengths = (
  fileContent: string
): ReadonlyMap<string, number | null> => {
  const sourceFile = createSourceFile(
    "navigation-file.tsx",
    fileContent,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  const arrayLengths = new Map<string, number | null>();

  walkNodes(sourceFile, (node) => {
    if (!isVariableDeclaration(node)) {
      return;
    }

    if (!(isIdentifier(node.name) && node.initializer)) {
      return;
    }

    if (!isVariableDeclarationList(node.parent)) {
      return;
    }

    if (node.parent.flags !== NodeFlags.Const) {
      return;
    }

    const initializer = unwrapExpression(node.initializer);

    if (!isArrayLiteralExpression(initializer)) {
      return;
    }

    const declarationName = node.name.text;
    const staticLength = initializer.elements.some((element) =>
      isSpreadElement(element)
    )
      ? null
      : initializer.elements.length;

    if (arrayLengths.has(declarationName)) {
      arrayLengths.set(declarationName, null);
      return;
    }

    arrayLengths.set(declarationName, staticLength);
  });

  return arrayLengths;
};

const getMappedCollectionLength = (
  node: Node,
  staticArrayLengths: ReadonlyMap<string, number | null>
): number | null | undefined => {
  if (
    !(isCallExpression(node) && isPropertyAccessExpression(node.expression)) ||
    node.expression.name.text !== "map"
  ) {
    return;
  }

  const collection = unwrapExpression(node.expression.expression);

  if (isArrayLiteralExpression(collection)) {
    return collection.elements.some((element) => isSpreadElement(element))
      ? null
      : collection.elements.length;
  }

  if (isIdentifier(collection)) {
    return staticArrayLengths.get(collection.text) ?? null;
  }

  return null;
};

const getStaticLinkMultiplicity = (
  ancestors: Node[],
  staticArrayLengths: ReadonlyMap<string, number | null>
): number | null => {
  let multiplicity = 1;

  for (const ancestor of ancestors) {
    const collectionLength = getMappedCollectionLength(
      ancestor,
      staticArrayLengths
    );

    if (collectionLength === undefined) {
      continue;
    }

    if (collectionLength === null) {
      return null;
    }

    multiplicity *= collectionLength;
  }

  return multiplicity;
};

const getStaticRenderedLinkCount = (
  element: JsxElement,
  staticArrayLengths: ReadonlyMap<string, number | null>
): number | null => {
  let hasUnknownMultiplicity = false;
  let linkCount = 0;

  walkNodes(element, (node, ancestors) => {
    if (!(isJsxElement(node) || isJsxSelfClosingElement(node))) {
      return;
    }

    const openingElement = isJsxElement(node) ? node.openingElement : node;
    const tagName = getJsxTagName(openingElement);

    if (!(tagName && ACTIONABLE_LINK_TAGS.has(tagName))) {
      return;
    }

    const multiplicity = getStaticLinkMultiplicity(
      ancestors,
      staticArrayLengths
    );

    if (multiplicity === null) {
      hasUnknownMultiplicity = true;
      return;
    }

    linkCount += multiplicity;
  });

  return hasUnknownMultiplicity ? null : linkCount;
};

const hasDirectMobileNavigation = (
  scopeContent: string,
  fileContent: string
): boolean => {
  const sourceFile = createSourceFile(
    "navigation-scope.tsx",
    scopeContent,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  const staticArrayLengths = getStaticArrayLengths(fileContent);
  let hasResponsiveNavigation = false;

  walkNodes(sourceFile, (node, ancestors) => {
    if (!(isJsxElement(node) && getJsxTagName(node.openingElement) === "nav")) {
      return;
    }

    const className = getJsxAttributeValue(node.openingElement, "className");
    const classValue =
      className.kind === "static" && typeof className.value === "string"
        ? className.value
        : null;
    const accessibleName = getJsxAttributeValue(
      node.openingElement,
      "aria-label"
    );
    const staticLinkCount = getStaticRenderedLinkCount(
      node,
      staticArrayLengths
    );
    const hasStaticallyBoundedCompactLinks =
      staticLinkCount !== null &&
      staticLinkCount > 0 &&
      staticLinkCount <= MAX_COMPACT_PRIMARY_LINKS;
    const hasNamedCompactPrimaryLayout =
      classValue !== null &&
      COMPACT_PRIMARY_MOBILE_LAYOUT_PATTERN.test(classValue) &&
      accessibleName.kind === "static" &&
      typeof accessibleName.value === "string" &&
      PRIMARY_NAVIGATION_LABEL_PATTERN.test(accessibleName.value.trim()) &&
      hasStaticallyBoundedCompactLinks;

    if (
      classValue &&
      (DIRECT_MOBILE_LAYOUT_PATTERN.test(classValue) ||
        hasNamedCompactPrimaryLayout) &&
      hasNavigationAndLink(node) &&
      getResponsiveVisibility(node.openingElement, ancestors).bands[0] ===
        "visible"
    ) {
      hasResponsiveNavigation = true;
    }
  });

  return hasResponsiveNavigation;
};

/** Maps each imported local name to its module and exported name. */
const getFileImportBindings = (
  file: SourceFile
): Map<string, ImportBinding> => {
  const sourceFile = createSourceFile(
    file.path,
    file.content,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  const imports = new Map<string, ImportBinding>();

  for (const statement of sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier)
      )
    ) {
      continue;
    }

    const moduleName = statement.moduleSpecifier.text;
    const importClause = statement.importClause;

    if (importClause?.name) {
      imports.set(importClause.name.text, {
        importedName: "default",
        moduleName,
      });
    }

    const namedBindings = importClause?.namedBindings;

    if (namedBindings && isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        imports.set(element.name.text, {
          importedName: (element.propertyName ?? element.name).text,
          moduleName,
        });
      }
    }
  }

  return imports;
};

/** Maps each imported local name to the module it came from. */
const getFileImports = (file: SourceFile): Map<string, string> =>
  new Map(
    [...getFileImportBindings(file)].map(([localName, binding]) => [
      localName,
      binding.moduleName,
    ])
  );

/**
 * Component tags rendered beneath a `<SidebarProvider>`. Used to prove the
 * provider actually mounts the file that composes the sidebar, rather than
 * accepting any project that merely contains both somewhere.
 */
const getTagsRenderedInside = (
  file: SourceFile,
  containerTagName: string
): string[] => {
  const sourceFile = createSourceFile(
    file.path,
    file.content,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  const tags: string[] = [];

  walkNodes(sourceFile, (node) => {
    if (
      !(
        isJsxElement(node) &&
        getJsxTagName(node.openingElement) === containerTagName
      )
    ) {
      return;
    }

    walkNodes(node, (child) => {
      if (!(isJsxOpeningElement(child) || isJsxSelfClosingElement(child))) {
        return;
      }

      const tagName = getJsxTagName(child)?.split(".")[0];

      if (tagName && !INTRINSIC_TAG_PATTERN.test(tagName)) {
        tags.push(tagName);
      }
    });
  });

  return tags;
};

/**
 * Whether a sidebar composition actually contains navigation. Real sidebars
 * usually delegate their links to a nav sub-component, so a literal link in
 * the same file is not required — but the component that owns the links must
 * still resolve to a file in the project.
 */
const sidebarRendersNavigation = (
  sidebarFile: SourceFile,
  authoredFiles: Map<string, SourceFile>,
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver
): boolean => {
  if (SHADCN_SIDEBAR_COMPOSITION_PATTERN.test(sidebarFile.content)) {
    return true;
  }

  const imports = getFileImports(sidebarFile);

  for (const tagName of getTagsRenderedInside(sidebarFile, "Sidebar")) {
    const moduleName = imports.get(tagName);

    if (!moduleName) {
      continue;
    }

    const resolvedPath = resolveProjectModulePath({
      containingFile: sidebarFile.path,
      hasCandidate: (candidate) => authoredFiles.has(candidate),
      moduleName,
      project,
      resolver,
    });
    const navFile = resolvedPath ? authoredFiles.get(resolvedPath) : null;

    if (navFile && SIDEBAR_LINK_PATTERN.test(navFile.content)) {
      return true;
    }
  }

  return false;
};

/**
 * The shadcn docs layout — and `shadcn add sidebar` — puts
 * `<SidebarProvider>` in the root layout and `<Sidebar>` in its own
 * `app-sidebar` module, so the two halves are looked up separately and then
 * linked by resolving the provider's own children one hop.
 */
const findLinkedSidebarComposition = (
  providerFiles: SourceFile[],
  compositionFiles: SourceFile[],
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver
): SourceFile | null => {
  const compositionsByPath = new Map(
    compositionFiles.map((file) => [path.resolve(file.path), file])
  );

  for (const providerFile of providerFiles) {
    // A file holding both halves needs no resolution.
    const selfComposition = compositionsByPath.get(
      path.resolve(providerFile.path)
    );

    if (selfComposition) {
      return selfComposition;
    }

    const imports = getFileImports(providerFile);

    for (const tagName of getTagsRenderedInside(
      providerFile,
      "SidebarProvider"
    )) {
      const moduleName = imports.get(tagName);

      if (!moduleName) {
        continue;
      }

      const resolvedPath = resolveProjectModulePath({
        containingFile: providerFile.path,
        hasCandidate: (candidate) => compositionsByPath.has(candidate),
        moduleName,
        project,
        resolver,
      });
      const composition = resolvedPath
        ? compositionsByPath.get(resolvedPath)
        : null;

      if (composition) {
        return composition;
      }
    }
  }

  return null;
};

const findShadcnSidebarMobileNavigation = (
  files: SourceFile[],
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver
): SourceFile | null => {
  const runtimeFile = files.find(
    (file) =>
      SHADCN_SIDEBAR_RUNTIME_FILE_PATTERN.test(file.path) &&
      SHADCN_SIDEBAR_RUNTIME_PATTERN.test(file.content)
  );

  if (!runtimeFile) {
    return null;
  }

  const authoredSidebarFiles = files.filter(
    (file) =>
      !GENERATED_UI_PATH_PATTERN.test(file.path) &&
      SHADCN_SIDEBAR_IMPORT_PATTERN.test(file.content)
  );
  const hasTrigger = authoredSidebarFiles.some(
    (file) =>
      SHADCN_SIDEBAR_TRIGGER_PATTERN.test(file.content) ||
      (USE_SIDEBAR_PATTERN.test(file.content) &&
        TOGGLE_SIDEBAR_PATTERN.test(file.content) &&
        SHADCN_SIDEBAR_HOOK_TRIGGER_PATTERN.test(file.content))
  );

  if (!hasTrigger) {
    return null;
  }

  // Nav sub-components need not import the sidebar module, so the link hop
  // is searched against every authored file.
  const authoredFilesByPath = new Map(
    files
      .filter((file) => !GENERATED_UI_PATH_PATTERN.test(file.path))
      .map((file) => [path.resolve(file.path), file])
  );

  return findLinkedSidebarComposition(
    authoredSidebarFiles.filter((file) =>
      SHADCN_SIDEBAR_PROVIDER_PATTERN.test(file.content)
    ),
    authoredSidebarFiles.filter(
      (file) =>
        SHADCN_SIDEBAR_ELEMENT_PATTERN.test(file.content) &&
        sidebarRendersNavigation(file, authoredFilesByPath, project, resolver)
    ),
    project,
    resolver
  );
};

const isExported = (statement: FunctionDeclaration | VariableStatement) =>
  getModifiers(statement)?.some(
    (modifier) => modifier.kind === SyntaxKind.ExportKeyword
  ) ?? false;

const isDefaultExported = (statement: FunctionDeclaration) =>
  getModifiers(statement)?.some(
    (modifier) => modifier.kind === SyntaxKind.DefaultKeyword
  ) ?? false;

const containsScope = (node: Node, scope: SourceScope): boolean =>
  node.getStart(scope.file.sourceFile) <= scope.start &&
  node.getEnd() >= scope.end;

const addFunctionOwnerNames = (
  statement: FunctionDeclaration,
  names: NavigationOwnerNames
): void => {
  const localName = statement.name?.text;

  if (localName) {
    names.local.add(localName);
  }

  if (!isExported(statement)) {
    return;
  }

  if (isDefaultExported(statement)) {
    names.exported.add("default");
  } else if (localName) {
    names.exported.add(localName);
  }
};

const addVariableOwnerNames = (
  statement: VariableStatement,
  scopes: SourceScope[],
  names: NavigationOwnerNames
): void => {
  for (const declaration of statement.declarationList.declarations) {
    if (
      !(
        isIdentifier(declaration.name) &&
        scopes.some((scope) => containsScope(declaration, scope))
      )
    ) {
      continue;
    }

    names.local.add(declaration.name.text);

    if (isExported(statement)) {
      names.exported.add(declaration.name.text);
    }
  }
};

/** `export default NavLinks` and `export { NavLinks as MainNav }`. */
const addSeparateExportNames = (
  statement: Node,
  names: NavigationOwnerNames
): void => {
  if (
    isExportAssignment(statement) &&
    !statement.isExportEquals &&
    isIdentifier(statement.expression) &&
    names.local.has(statement.expression.text)
  ) {
    names.exported.add("default");
    return;
  }

  if (
    !(
      isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      isNamedExports(statement.exportClause)
    )
  ) {
    return;
  }

  for (const element of statement.exportClause.elements) {
    if (names.local.has((element.propertyName ?? element.name).text)) {
      names.exported.add(element.name.text);
    }
  }
};

/** Names of the top-level components that own the given navigation scopes. */
const getNavigationOwnerNames = (
  scopes: SourceScope[]
): NavigationOwnerNames => {
  const names: NavigationOwnerNames = { exported: new Set(), local: new Set() };
  const statements = scopes[0]?.file.sourceFile.statements ?? [];

  for (const statement of statements) {
    if (!scopes.some((scope) => containsScope(statement, scope))) {
      continue;
    }

    if (isFunctionDeclaration(statement)) {
      addFunctionOwnerNames(statement, names);
    } else if (isVariableStatement(statement)) {
      addVariableOwnerNames(statement, scopes, names);
    }
  }

  for (const statement of statements) {
    addSeparateExportNames(statement, names);
  }

  return names;
};

/**
 * Navigation is often authored in its own component and rendered inside a
 * Sheet or Drawer by a separate mobile menu. Finds a panel scope that has a
 * responsive trigger and renders a navigation-owning component — imported
 * from its own module or declared in the same file — inside its content.
 */
const findPanelRenderedNavigation = async (
  navigationScopes: SourceScope[],
  project: ProjectDiscovery,
  resolver: ProjectModuleResolver
): Promise<SourceScope | null> => {
  const scopesByPath = new Map<string, SourceScope[]>();

  for (const scope of navigationScopes) {
    const filePath = path.resolve(scope.file.filePath);
    scopesByPath.set(filePath, [...(scopesByPath.get(filePath) ?? []), scope]);
  }

  const ownerNamesByPath = new Map(
    [...scopesByPath].map(([filePath, scopes]) => [
      filePath,
      getNavigationOwnerNames(scopes),
    ])
  );
  const panelScopes = (
    await findOwnedSourceScopes(project, MOBILE_PANEL_CONTENT_PATTERN)
  ).filter(
    (scope) =>
      !GENERATED_UI_PATH_PATTERN.test(scope.file.filePath) &&
      hasPrimitiveMobileNavigation(scope.content)
  );

  for (const panelScope of panelScopes) {
    const panelPath = panelScope.file.filePath;
    const imports = getFileImportBindings({
      content: panelScope.file.content,
      path: panelPath,
    });
    const renderedTags = MOBILE_PANEL_CONTENT_TAGS.flatMap((containerTag) =>
      getTagsRenderedInside(
        { content: panelScope.content, path: panelPath },
        containerTag
      )
    );

    for (const tagName of renderedTags) {
      const binding = imports.get(tagName);

      if (!binding) {
        if (ownerNamesByPath.get(path.resolve(panelPath))?.local.has(tagName)) {
          return panelScope;
        }

        continue;
      }

      const resolvedPath = resolveProjectModulePath({
        containingFile: panelPath,
        hasCandidate: (candidate) => ownerNamesByPath.has(candidate),
        moduleName: binding.moduleName,
        project,
        resolver,
      });

      if (
        resolvedPath &&
        ownerNamesByPath.get(resolvedPath)?.exported.has(binding.importedName)
      ) {
        return panelScope;
      }
    }
  }

  return null;
};

const mobileNavPresentRule: AuditRule = {
  adapters: ["core"],
  category: "interaction",
  confidence: "medium",
  description:
    "Checks apps with navigation for a responsive mobile trigger and panel.",
  id: "mobile-nav-present",
  maxScore: 3,
  run: async ({ filesystemRoot, project }) => {
    const sourceFiles = await getProjectSourceFiles(project);
    const navigationScopes = (
      await findOwnedSourceScopes(project, NAVIGATION_PATTERN)
    ).filter((scope) => !GENERATED_UI_PATH_PATTERN.test(scope.file.filePath));

    if (navigationScopes.length === 0) {
      return notApplicable("No app-level navigation was found.");
    }

    for (const scope of navigationScopes) {
      if (
        hasPrimitiveMobileNavigation(scope.content) ||
        hasCustomMobileNavigation(scope.content)
      ) {
        return pass(
          "Responsive mobile navigation trigger and controlled panel found in one navigation surface.",
          scope.file.filePath,
          scope.line
        );
      }

      if (hasDirectMobileNavigation(scope.content, scope.file.content)) {
        return pass(
          "Always-visible navigation links use an explicit small-screen layout.",
          scope.file.filePath,
          scope.line
        );
      }
    }

    const resolver = await getProjectModuleResolver(project, filesystemRoot);
    const sidebarNavigation = findShadcnSidebarMobileNavigation(
      sourceFiles,
      project,
      resolver
    );
    if (sidebarNavigation) {
      return pass(
        "Mounted shadcn Sidebar has a mobile Sheet runtime and an app-level trigger.",
        sidebarNavigation.path,
        getTextLineNumber(
          sidebarNavigation.content,
          SHADCN_SIDEBAR_COMPOSITION_PATTERN
        )
      );
    }

    const panelNavigation = await findPanelRenderedNavigation(
      navigationScopes,
      project,
      resolver
    );
    if (panelNavigation) {
      return pass(
        "Navigation component is rendered inside a Sheet or Drawer panel with a responsive mobile trigger.",
        panelNavigation.file.filePath,
        panelNavigation.line
      );
    }

    const navigationScope = navigationScopes[0];
    return fail(
      "Navigation has no verifiable responsive mobile trigger and controlled panel.",
      "Add an accessible small-screen trigger connected to a responsive panel, or keep navigation links visible in an explicit small-screen layout.",
      {
        filePath: navigationScope?.file.filePath,
        line: navigationScope?.line,
        roast: "Desktop-only navigation in a phone-shaped world. Brave.",
      }
    );
  },
  severity: "warning",
  title: "mobile navigation is present",
};

export { mobileNavPresentRule };
