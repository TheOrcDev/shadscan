import path from "node:path";
import {
  createSourceFile,
  type Expression,
  forEachChild,
  isArrayLiteralExpression,
  isIdentifier,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isStringLiteral,
  type Node,
  type ObjectLiteralExpression,
  ScriptKind,
  ScriptTarget,
} from "typescript";
import type { AuditRule } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import { isUnderDirectory } from "./react-router-modules";
import { fail, notApplicable, pass } from "./rule-result";
import {
  findFiles,
  getProjectSourceFiles,
  readProjectSourceFile,
  type SourceFile,
} from "./source-files";

/** Document-level opt-outs in the root shell: meta robots or Metadata API. */
const SHELL_NOINDEX_PATTERN = /\bnoindex\b|\bindex\s*:\s*false\b/i;
const ROBOTS_HEADER_PATTERN = /x-robots-tag/i;
const NOINDEX_PATTERN = /\bnoindex\b/i;
const ROBOTS_MODULE_DISALLOW_PATTERN = /\bdisallow\b/i;
const ROBOTS_TXT_LINE_PATTERN = /^\s*([A-Za-z-]+)\s*:\s*([^#]*?)\s*(?:#.*)?$/;
const LINE_BREAK_PATTERN = /\r?\n/;
const SCRIPT_EXTENSIONS = ["tsx", "jsx", "ts", "js"];
const CONFIG_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts"];
const ROBOTS_PATTERNS = [
  "app/robots.{js,ts}",
  "src/app/robots.{js,ts}",
  "public/robots.txt",
];
const SITEMAP_PATTERNS = [
  "app/sitemap.{js,ts}",
  "src/app/sitemap.{js,ts}",
  "public/sitemap.xml",
];

const getScriptCandidates = (
  directory: string,
  baseNames: string[],
  extensions: string[] = SCRIPT_EXTENSIONS
): string[] =>
  baseNames.flatMap((baseName) =>
    extensions.map((extension) =>
      path.join(directory, `${baseName}.${extension}`)
    )
  );

const readExistingFiles = async (
  project: ProjectDiscovery,
  candidates: string[]
): Promise<SourceFile[]> => {
  const files: SourceFile[] = [];

  for (const candidate of new Set(candidates)) {
    const file = await readProjectSourceFile(project, candidate);

    if (file) {
      files.push(file);
    }
  }

  return files;
};

/**
 * Files whose document-level indexing directives apply to the whole app: the
 * root document or shell, and shared Astro layouts. A `noindex` on a single
 * page or nested layout only opts that subtree out of search.
 */
const getAppShellFiles = async (
  project: ProjectDiscovery
): Promise<SourceFile[]> => {
  const { paths, rootDir } = project;
  const candidates = [path.join(rootDir, "index.html")];

  if (paths.appDir) {
    candidates.push(...getScriptCandidates(paths.appDir, ["layout"]));
  }

  if (paths.pagesDir) {
    candidates.push(
      ...getScriptCandidates(paths.pagesDir, ["_app", "_document"])
    );
  }

  if (paths.routesDir) {
    candidates.push(...getScriptCandidates(paths.routesDir, ["__root"]));
  }

  if (paths.reactRouterRoot) {
    candidates.push(paths.reactRouterRoot);
  }

  if (paths.bladeRootView) {
    candidates.push(paths.bladeRootView);
  }

  const astroLayoutsDir = path.join(rootDir, "src", "layouts");
  const astroLayouts = (await getProjectSourceFiles(project)).filter(
    (file) =>
      file.path.endsWith(".astro") &&
      isUnderDirectory(file.path, astroLayoutsDir)
  );

  return [...(await readExistingFiles(project, candidates)), ...astroLayouts];
};

/** Next config and middleware/proxy files that can set response headers. */
const getHeaderConfigFiles = (
  project: ProjectDiscovery
): Promise<SourceFile[]> => {
  const { rootDir } = project;

  return readExistingFiles(project, [
    ...getScriptCandidates(rootDir, ["next.config"], CONFIG_EXTENSIONS),
    ...getScriptCandidates(rootDir, ["middleware", "proxy"]),
    ...getScriptCandidates(path.join(rootDir, "src"), ["middleware", "proxy"]),
  ]);
};

/** True when a `User-agent: *` group in robots.txt disallows `/`. */
const robotsTxtDisallowsAll = (content: string): boolean => {
  let groupAgents: string[] = [];
  let groupHasRules = false;

  for (const line of content.split(LINE_BREAK_PATTERN)) {
    const match = ROBOTS_TXT_LINE_PATTERN.exec(line);
    const field = match?.[1]?.toLowerCase();
    const value = match?.[2] ?? "";

    if (!field || field === "sitemap") {
      continue;
    }

    if (field === "user-agent") {
      if (groupHasRules) {
        groupAgents = [];
        groupHasRules = false;
      }

      groupAgents.push(value);
      continue;
    }

    groupHasRules = true;

    if (field === "disallow" && value === "/" && groupAgents.includes("*")) {
      return true;
    }
  }

  return false;
};

const getStaticStrings = (expression: Expression): string[] | null => {
  if (
    isStringLiteral(expression) ||
    isNoSubstitutionTemplateLiteral(expression)
  ) {
    return [expression.text];
  }

  if (!isArrayLiteralExpression(expression)) {
    return null;
  }

  return expression.elements.flatMap((element) =>
    isStringLiteral(element) || isNoSubstitutionTemplateLiteral(element)
      ? [element.text]
      : []
  );
};

const getRuleProperty = (
  rule: ObjectLiteralExpression,
  name: string
): Expression | null => {
  for (const property of rule.properties) {
    if (
      isPropertyAssignment(property) &&
      (isIdentifier(property.name) || isStringLiteral(property.name)) &&
      property.name.text === name
    ) {
      return property.initializer;
    }
  }

  return null;
};

/**
 * True when a robots module rule that applies to every crawler (`userAgent`
 * absent or `"*"`) disallows `/`. A rule that only blocks one crawler, such
 * as GPTBot, does not opt the app out of search.
 */
const robotsModuleDisallowsAll = (file: SourceFile): boolean => {
  if (!ROBOTS_MODULE_DISALLOW_PATTERN.test(file.content)) {
    return false;
  }

  const sourceFile = createSourceFile(
    file.path,
    file.content,
    ScriptTarget.Latest,
    true,
    file.path.endsWith(".ts") ? ScriptKind.TS : ScriptKind.JS
  );
  let disallowsAll = false;
  const visit = (node: Node): void => {
    if (disallowsAll) {
      return;
    }

    if (isObjectLiteralExpression(node)) {
      const disallow = getRuleProperty(node, "disallow");
      const userAgent = getRuleProperty(node, "userAgent");
      const userAgents = userAgent ? getStaticStrings(userAgent) : ["*"];

      if (
        disallow &&
        getStaticStrings(disallow)?.includes("/") &&
        userAgents?.includes("*")
      ) {
        disallowsAll = true;
        return;
      }
    }

    forEachChild(node, visit);
  };
  visit(sourceFile);

  return disallowsAll;
};

const robotsFileDisallowsAll = (file: SourceFile): boolean =>
  file.path.endsWith(".txt")
    ? robotsTxtDisallowsAll(file.content)
    : robotsModuleDisallowsAll(file);

const hasAppWideIndexingOptOut = async (
  project: ProjectDiscovery,
  robotsFiles: string[]
): Promise<boolean> => {
  if (
    (await readExistingFiles(project, robotsFiles)).some(robotsFileDisallowsAll)
  ) {
    return true;
  }

  if (
    (await getAppShellFiles(project)).some((file) =>
      SHELL_NOINDEX_PATTERN.test(file.content)
    )
  ) {
    return true;
  }

  return (await getHeaderConfigFiles(project)).some(
    (file) =>
      ROBOTS_HEADER_PATTERN.test(file.content) &&
      NOINDEX_PATTERN.test(file.content)
  );
};

const publicAppSeoFilesPresentRule: AuditRule = {
  adapters: [
    "astro-react",
    "laravel-inertia-react",
    "react-router-framework",
    "next-app-router",
    "next-hybrid-router",
    "next-pages-router",
    "tanstack-start",
    "vite-react",
  ],
  category: "production-polish",
  confidence: "low",
  description:
    "Looks for robots and sitemap files in web apps that appear publicly indexable.",
  id: "public-app-seo-files-present",
  maxScore: 0,
  run: async ({ project }) => {
    const robotsFiles = await findFiles(project.rootDir, ROBOTS_PATTERNS);

    if (await hasAppWideIndexingOptOut(project, robotsFiles)) {
      return notApplicable(
        "The app appears to opt out of indexing; public SEO files are not required."
      );
    }

    const sitemapFiles = await findFiles(project.rootDir, SITEMAP_PATTERNS);
    const missingFiles: string[] = [];

    if (robotsFiles.length === 0) {
      missingFiles.push("robots");
    }

    if (sitemapFiles.length === 0) {
      missingFiles.push("sitemap");
    }

    if (missingFiles.length === 0) {
      return pass(
        "Robots and sitemap files are present for the public app.",
        robotsFiles[0]
      );
    }

    return fail(
      `The apparently public app is missing ${missingFiles.join(" and ")} files.`,
      "Add framework-native robots and sitemap files, or explicitly configure noindex when the app should remain private.",
      { filePath: project.paths.packageJson }
    );
  },
  severity: "info",
  title: "public apps expose robots and sitemap files",
};

export { publicAppSeoFilesPresentRule };
