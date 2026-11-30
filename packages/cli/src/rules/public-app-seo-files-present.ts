import path from "node:path";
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

// `Disallow: /` in robots.txt, or `disallow: "/"` / `disallow: ["/"]` in a
// framework robots module.
const PRIVATE_INDEXING_PATTERN =
  /\bnoindex\b|\bindex\s*:\s*false\b|Disallow\s*:\s*(?:\/(?:\s|$)|\[?\s*["'`]\/["'`])/i;
const SCRIPT_EXTENSIONS = ["tsx", "jsx", "ts", "js"];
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
  baseNames: string[]
): string[] =>
  baseNames.flatMap((baseName) =>
    SCRIPT_EXTENSIONS.map((extension) =>
      path.join(directory, `${baseName}.${extension}`)
    )
  );

/**
 * Files whose indexing directives apply to the whole app: robots files, the
 * root document or shell, and shared Astro layouts. A `noindex` on a single
 * page or nested layout only opts that subtree out of search.
 */
const getAppWideIndexingFiles = async (
  project: ProjectDiscovery,
  robotsFiles: string[]
): Promise<SourceFile[]> => {
  const { paths, rootDir } = project;
  const candidates = [...robotsFiles, path.join(rootDir, "index.html")];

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

  const files: SourceFile[] = [];

  for (const candidate of new Set(candidates)) {
    const file = await readProjectSourceFile(project, candidate);

    if (file) {
      files.push(file);
    }
  }

  const astroLayoutsDir = path.join(rootDir, "src", "layouts");
  const astroLayouts = (await getProjectSourceFiles(project)).filter(
    (file) =>
      file.path.endsWith(".astro") &&
      isUnderDirectory(file.path, astroLayoutsDir)
  );

  return [...files, ...astroLayouts];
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
    const appWideFiles = await getAppWideIndexingFiles(project, robotsFiles);
    const privateIndexingFile = appWideFiles.find((file) =>
      PRIVATE_INDEXING_PATTERN.test(file.content)
    );

    if (privateIndexingFile) {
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
