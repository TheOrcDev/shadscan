import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  canHaveModifiers,
  type FunctionDeclaration,
  forEachChild,
  getModifiers,
  isAwaitExpression,
  isCallExpression,
  isExportAssignment,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isNumericLiteral,
  isObjectBindingPattern,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableStatement,
  type Node,
  SyntaxKind,
  type SourceFile as TypeScriptSourceFile,
} from "typescript";
import { getParsedSourceFile, parseProjectSourceFiles } from "../ast";
import type { AuditRule } from "../audit";
import { compareCodeUnits } from "../deterministic-order";
import {
  getReactRouterAppFiles,
  getReactRouterRouteModules,
  HYDRATE_FALLBACK_EXPORT_PATTERN,
  LOADER_EXPORT_PATTERN,
  USE_NAVIGATION_PATTERN,
} from "./react-router-modules";
import { fail, notApplicable, pass } from "./rule-result";
import {
  fileExists,
  findFiles,
  findSourceMatch,
  getProjectSourceFiles,
  getTextLineNumber,
  readProjectSourceFile,
} from "./source-files";

interface DynamicRouteEvidence {
  line: number;
  signal: string;
}

const SUSPENSE_FALLBACK_PATTERN = /<Suspense\b[^>]*\bfallback=/;
const REQUEST_API_IMPORTS = new Set([
  "connection",
  "cookies",
  "draftMode",
  "headers",
]);

const getLineNumber = (sourceFile: TypeScriptSourceFile, node: Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

const hasModifier = (node: Node, kind: SyntaxKind): boolean =>
  canHaveModifiers(node) &&
  Boolean(getModifiers(node)?.some((modifier) => modifier.kind === kind));

const getExplicitDynamicEvidence = (
  sourceFile: TypeScriptSourceFile
): DynamicRouteEvidence | null => {
  for (const statement of sourceFile.statements) {
    if (
      !(
        isVariableStatement(statement) &&
        hasModifier(statement, SyntaxKind.ExportKeyword)
      )
    ) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (!(isIdentifier(declaration.name) && declaration.initializer)) {
        continue;
      }

      if (
        declaration.name.text === "dynamic" &&
        isStringLiteral(declaration.initializer) &&
        declaration.initializer.text === "force-dynamic"
      ) {
        return {
          line: getLineNumber(sourceFile, declaration),
          signal: 'dynamic = "force-dynamic"',
        };
      }

      if (
        declaration.name.text === "revalidate" &&
        isNumericLiteral(declaration.initializer) &&
        Number(declaration.initializer.text) === 0
      ) {
        return {
          line: getLineNumber(sourceFile, declaration),
          signal: "revalidate = 0",
        };
      }
    }
  }

  return null;
};

const getRequestApiBindings = (
  sourceFile: TypeScriptSourceFile
): Set<string> => {
  const bindings = new Set<string>();

  for (const statement of sourceFile.statements) {
    if (
      !(
        isImportDeclaration(statement) &&
        isStringLiteral(statement.moduleSpecifier) &&
        ["next/headers", "next/server"].includes(statement.moduleSpecifier.text)
      )
    ) {
      continue;
    }

    const namedBindings = statement.importClause?.namedBindings;

    if (!(namedBindings && isNamedImports(namedBindings))) {
      continue;
    }

    for (const element of namedBindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text;

      if (REQUEST_API_IMPORTS.has(importedName)) {
        bindings.add(element.name.text);
      }
    }
  }

  return bindings;
};

const getDefaultPageFunction = (
  sourceFile: TypeScriptSourceFile
): FunctionDeclaration | null => {
  for (const statement of sourceFile.statements) {
    if (
      isFunctionDeclaration(statement) &&
      hasModifier(statement, SyntaxKind.ExportKeyword) &&
      hasModifier(statement, SyntaxKind.DefaultKeyword)
    ) {
      return statement;
    }
  }

  const defaultExport = sourceFile.statements.find(isExportAssignment);

  if (!(defaultExport && isIdentifier(defaultExport.expression))) {
    return null;
  }

  const defaultExportName = defaultExport.expression.text;

  return (
    sourceFile.statements.find(
      (statement): statement is FunctionDeclaration =>
        isFunctionDeclaration(statement) &&
        statement.name?.text === defaultExportName
    ) ?? null
  );
};

const getSearchParamsBindings = (
  pageFunction: FunctionDeclaration
): { direct: Set<string>; props: Set<string> } => {
  const direct = new Set<string>();
  const props = new Set<string>();
  const firstParameter = pageFunction.parameters[0];

  if (!firstParameter) {
    return { direct, props };
  }

  if (isIdentifier(firstParameter.name)) {
    props.add(firstParameter.name.text);
    return { direct, props };
  }

  if (!isObjectBindingPattern(firstParameter.name)) {
    return { direct, props };
  }

  for (const element of firstParameter.name.elements) {
    const propertyName = element.propertyName;
    let sourceName: string | null = null;

    if (
      propertyName &&
      (isIdentifier(propertyName) || isStringLiteral(propertyName))
    ) {
      sourceName = propertyName.text;
    } else if (isIdentifier(element.name)) {
      sourceName = element.name.text;
    }

    if (sourceName === "searchParams" && isIdentifier(element.name)) {
      direct.add(element.name.text);
    }
  }

  return { direct, props };
};

const getCallDynamicEvidence = (
  node: Node,
  sourceFile: TypeScriptSourceFile,
  requestApiBindings: Set<string>,
  searchParamsBindings: Set<string>
): DynamicRouteEvidence | null => {
  if (!(isCallExpression(node) && isIdentifier(node.expression))) {
    return null;
  }

  if (requestApiBindings.has(node.expression.text)) {
    return {
      line: getLineNumber(sourceFile, node),
      signal: `${node.expression.text}()`,
    };
  }

  const consumesSearchParams =
    node.expression.text === "use" &&
    node.arguments.some(
      (argument) =>
        isIdentifier(argument) && searchParamsBindings.has(argument.text)
    );

  return consumesSearchParams
    ? {
        line: getLineNumber(sourceFile, node),
        signal: "searchParams consumption",
      }
    : null;
};

const getAwaitDynamicEvidence = (
  node: Node,
  sourceFile: TypeScriptSourceFile,
  searchParamsBindings: { direct: Set<string>; props: Set<string> }
): DynamicRouteEvidence | null => {
  if (!isAwaitExpression(node)) {
    return null;
  }

  const awaitsDirectBinding =
    isIdentifier(node.expression) &&
    searchParamsBindings.direct.has(node.expression.text);
  const awaitsPropsBinding =
    isPropertyAccessExpression(node.expression) &&
    isIdentifier(node.expression.expression) &&
    searchParamsBindings.props.has(node.expression.expression.text) &&
    node.expression.name.text === "searchParams";

  return awaitsDirectBinding || awaitsPropsBinding
    ? {
        line: getLineNumber(sourceFile, node),
        signal: "searchParams consumption",
      }
    : null;
};

const getPageDynamicEvidence = (
  sourceFile: TypeScriptSourceFile
): DynamicRouteEvidence | null => {
  const explicitEvidence = getExplicitDynamicEvidence(sourceFile);

  if (explicitEvidence) {
    return explicitEvidence;
  }

  const pageFunction = getDefaultPageFunction(sourceFile);

  if (!pageFunction?.body) {
    return null;
  }

  const requestApiBindings = getRequestApiBindings(sourceFile);
  const searchParamsBindings = getSearchParamsBindings(pageFunction);
  let evidence: DynamicRouteEvidence | null = null;

  const visit = (node: Node): void => {
    if (evidence) {
      return;
    }

    evidence =
      getCallDynamicEvidence(
        node,
        sourceFile,
        requestApiBindings,
        searchParamsBindings.direct
      ) ?? getAwaitDynamicEvidence(node, sourceFile, searchParamsBindings);

    if (!evidence) {
      forEachChild(node, visit);
    }
  };

  visit(pageFunction.body);
  return evidence;
};

const hasNearestLoadingFile = async (
  pagePath: string,
  appDir: string
): Promise<boolean> => {
  let currentDir = path.dirname(pagePath);
  const resolvedAppDir = path.resolve(appDir);

  while (currentDir.startsWith(resolvedAppDir)) {
    for (const extension of ["tsx", "jsx", "ts", "js"]) {
      if (await fileExists(path.join(currentDir, `loading.${extension}`))) {
        return true;
      }
    }

    if (currentDir === resolvedAppDir) {
      break;
    }

    currentDir = path.dirname(currentDir);
  }

  return false;
};

const TANSTACK_LOADER_PATTERN = /\bloader\s*:/;
const TANSTACK_PENDING_PATTERN =
  /\b(?:defaultPendingComponent|pendingComponent)\s*:/;
// Only the router's `defaultPendingComponent` covers every route; a
// route-level `pendingComponent` covers that route alone.
const TANSTACK_CREATE_ROUTER_PATTERN = /\bcreateRouter\b/;
const TANSTACK_DEFAULT_PENDING_PATTERN = /\bdefaultPendingComponent\s*[:,}]/;
const SUSPENSE_MARKUP_PATTERN = /<Suspense\b/;

const runTanstackStartCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  const routesDir = project.paths.routesDir;

  if (!routesDir) {
    return notApplicable("No TanStack Start routes directory was found.");
  }

  const relativeRoutesDir = path.relative(project.rootDir, routesDir);
  const routePaths = (
    await findFiles(project.rootDir, [
      path.join(relativeRoutesDir, "**/*.{js,jsx,ts,tsx}"),
      path.join(relativeRoutesDir, "*.{js,jsx,ts,tsx}"),
    ])
  ).sort(compareCodeUnits);
  let loaderRouteCount = 0;
  let firstUncoveredRoute: { line: number | undefined; path: string } | null =
    null;
  let hasDefaultPending = false;

  const sourceFiles = await getProjectSourceFiles(project);
  for (const file of sourceFiles) {
    if (
      TANSTACK_CREATE_ROUTER_PATTERN.test(file.content) &&
      TANSTACK_DEFAULT_PENDING_PATTERN.test(file.content)
    ) {
      hasDefaultPending = true;
      break;
    }
  }

  for (const routePath of routePaths) {
    const content = await readFile(routePath, "utf8");

    if (!TANSTACK_LOADER_PATTERN.test(content)) {
      continue;
    }

    loaderRouteCount += 1;

    if (
      TANSTACK_PENDING_PATTERN.test(content) ||
      SUSPENSE_MARKUP_PATTERN.test(content) ||
      hasDefaultPending
    ) {
      continue;
    }

    firstUncoveredRoute ??= {
      line: getTextLineNumber(content, TANSTACK_LOADER_PATTERN),
      path: routePath,
    };
  }

  if (firstUncoveredRoute) {
    return fail(
      "Route declares a loader but has no pending coverage.",
      "Add `pendingComponent` to the route, `defaultPendingComponent` to `createRouter`, or wrap async content in Suspense with a useful fallback.",
      {
        filePath: firstUncoveredRoute.path,
        line: firstUncoveredRoute.line,
        roast: "A blank screen is not suspense. It is a hostage situation.",
      }
    );
  }

  if (loaderRouteCount === 0) {
    return notApplicable(
      "No TanStack Start routes declare loaders that would need pending coverage."
    );
  }

  return pass(
    `All ${loaderRouteCount} loader-backed routes have pending coverage.`
  );
};

const INERTIA_PROGRESS_DISABLED_PATTERN = /\bprogress\s*:\s*false\b/;
const INERTIA_ROUTER_START_PATTERN = /router\.on\(\s*["']start["']/;
const INERTIA_APP_ENTRY_CANDIDATES = [
  "resources/js/app.tsx",
  "resources/js/app.jsx",
  "resources/js/app.ts",
  "resources/js/app.js",
];

const runInertiaCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  let appEntry: Awaited<ReturnType<typeof readProjectSourceFile>> = null;

  for (const candidate of INERTIA_APP_ENTRY_CANDIDATES) {
    appEntry = await readProjectSourceFile(
      project,
      path.join(project.rootDir, candidate)
    );

    if (appEntry) {
      break;
    }
  }

  if (!appEntry) {
    return notApplicable(
      "No Inertia app entry (resources/js/app.tsx) was found."
    );
  }

  if (!INERTIA_PROGRESS_DISABLED_PATTERN.test(appEntry.content)) {
    return pass(
      "Inertia's navigation progress indicator is active.",
      appEntry.path
    );
  }

  const startHandler = await findSourceMatch(
    project,
    INERTIA_ROUTER_START_PATTERN
  );

  if (startHandler) {
    return pass(
      "Inertia progress is disabled but a custom router start handler provides loading feedback.",
      startHandler.file.path,
      startHandler.line
    );
  }

  return fail(
    "Inertia progress is disabled and no custom loading indicator was found.",
    'Re-enable the `progress` option in `createInertiaApp` or show loading feedback from a `router.on("start")` handler.',
    {
      filePath: appEntry.path,
      line: getTextLineNumber(
        appEntry.content,
        INERTIA_PROGRESS_DISABLED_PATTERN
      ),
      roast: "A blank screen is not suspense. It is a hostage situation.",
    }
  );
};

const runReactRouterCheck = async (
  project: Parameters<AuditRule["run"]>[0]["project"]
): Promise<ReturnType<AuditRule["run"]>> => {
  const modules = await getReactRouterRouteModules(project);
  const loaderModules = modules.filter((file) =>
    LOADER_EXPORT_PATTERN.test(file.content)
  );

  if (loaderModules.length === 0) {
    return notApplicable(
      "No React Router route modules export loaders that would need pending coverage."
    );
  }

  // Pending UI can live anywhere in the app: a HydrateFallback export, a
  // useNavigation() consumer, or a Suspense fallback around async content.
  const appFiles = await getReactRouterAppFiles(project);
  const coverage = appFiles.find(
    (file) =>
      HYDRATE_FALLBACK_EXPORT_PATTERN.test(file.content) ||
      USE_NAVIGATION_PATTERN.test(file.content) ||
      SUSPENSE_FALLBACK_PATTERN.test(file.content)
  );

  if (coverage) {
    return pass(
      `All ${loaderModules.length} loader-backed route modules have pending coverage.`,
      coverage.path
    );
  }

  const firstLoader = loaderModules[0];
  return fail(
    "Route modules declare loaders but the app has no pending coverage.",
    "Export `HydrateFallback` from a route module, or render pending UI from `useNavigation()` state.",
    {
      filePath: firstLoader?.path,
      line: firstLoader
        ? getTextLineNumber(firstLoader.content, LOADER_EXPORT_PATTERN)
        : undefined,
      roast: "A blank screen is not suspense. It is a hostage situation.",
    }
  );
};

const routeLoadingBoundaryPresentRule: AuditRule = {
  adapters: [
    "laravel-inertia-react",
    "next-app-router",
    "next-hybrid-router",
    "react-router-framework",
    "tanstack-start",
  ],
  category: "states",
  confidence: "medium",
  description:
    "Checks runtime-dynamic Next pages, loader-backed TanStack Start routes, and Inertia navigation for loading coverage.",
  id: "route-loading-boundary-present",
  maxScore: 4,
  run: async ({ project }) => {
    if (project.framework.adapter === "react-router-framework") {
      return runReactRouterCheck(project);
    }

    if (project.framework.adapter === "laravel-inertia-react") {
      return runInertiaCheck(project);
    }

    if (project.framework.adapter === "tanstack-start") {
      return runTanstackStartCheck(project);
    }

    const appDir = project.paths.appDir;

    if (!appDir) {
      return notApplicable("No Next App Router directory was found.");
    }

    const relativeAppDir = path.relative(project.rootDir, appDir);
    const pagePaths = (
      await findFiles(project.rootDir, [
        path.join(relativeAppDir, "**/page.{js,jsx,ts,tsx}"),
        path.join(relativeAppDir, "page.{js,jsx,ts,tsx}"),
      ])
    ).sort(compareCodeUnits);
    let dynamicRouteCount = 0;
    const parsedFilesByPath = new Map(
      (await parseProjectSourceFiles(project)).map((file) => [
        path.resolve(file.filePath),
        file,
      ])
    );

    for (const pagePath of pagePaths) {
      // Reuse the indexed AST; pages outside the source index are read here.
      const { content, sourceFile } =
        parsedFilesByPath.get(path.resolve(pagePath)) ??
        getParsedSourceFile({
          content: await readFile(pagePath, "utf8"),
          path: pagePath,
        });
      const dynamicEvidence = getPageDynamicEvidence(sourceFile);

      if (!dynamicEvidence) {
        continue;
      }

      dynamicRouteCount += 1;

      if (
        SUSPENSE_FALLBACK_PATTERN.test(content) ||
        (await hasNearestLoadingFile(pagePath, appDir))
      ) {
        continue;
      }

      return fail(
        `Runtime-dynamic route has no loading coverage (${dynamicEvidence.signal}).`,
        "Add a loading.tsx boundary in the route segment or wrap dynamic content in Suspense with a useful fallback.",
        {
          filePath: pagePath,
          line: dynamicEvidence.line,
          roast: "A blank screen is not suspense. It is a hostage situation.",
        }
      );
    }

    if (dynamicRouteCount === 0) {
      return notApplicable(
        "No statically identifiable runtime-dynamic Next pages were found."
      );
    }

    return pass(
      `All ${dynamicRouteCount} runtime-dynamic routes have loading coverage.`
    );
  },
  severity: "warning",
  title: "runtime-dynamic routes have loading boundaries",
};

export { routeLoadingBoundaryPresentRule };
