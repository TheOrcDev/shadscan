import path from "node:path";
import {
  type Expression,
  forEachChild,
  isAsExpression,
  isIdentifier,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isStringLiteral,
  type Node,
  type ObjectLiteralExpression,
  type PropertyName,
} from "typescript";
import {
  getLineNumber,
  type ParsedSourceFile,
  parseProjectSourceFiles,
} from "../ast";
import type { AuditRule, AuditRuleResult } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import { getAstroSourceFiles } from "./astro-mounts";
import { fail, notApplicable, pass } from "./rule-result";
import {
  findFiles,
  getProjectSourceFiles,
  getTextLineNumber,
  readProjectSourceFile,
} from "./source-files";
import { findContentEntry, getTanstackMetaFiles } from "./tanstack-head-meta";

const NEXT_SOCIAL_METADATA_PATTERN =
  /(?:openGraph|twitter)\s*:\s*\{[\s\S]*?images?\s*:/;
const HTML_SOCIAL_IMAGE_PATTERN =
  /<meta(?=[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'])(?=[^>]*content=["'][^"']+["'])[^>]*>/i;
// Astro and JSX templates (Pages Router, Inertia) pass values as
// expressions: content={ogImage}. An expression is present but unknown;
// `{undefined}`, `{null}`, and empty string expressions are not values.
const TEMPLATE_SOCIAL_IMAGE_PATTERN =
  /<meta(?=[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'])(?=[^>]*content=(?:["'][^"']+["']|\{(?!\s*(?:undefined|null|"\s*"|'\s*'|`\s*`)\s*\})[^}]+\}))[^>]*>/i;
const SOCIAL_IMAGE_META_KEYS = ["property", "name"] as const;
const SOCIAL_IMAGE_META_NAMES = ["og:image", "twitter:image"] as const;

const SOCIAL_METADATA_KEYS = new Set(["openGraph", "twitter"]);
const SOCIAL_IMAGE_KEYS = new Set(["image", "images"]);

const getStaticPropertyName = (name: PropertyName): string | null =>
  isIdentifier(name) || isStringLiteral(name) ? name.text : null;

const hasOwnImageProperty = (object: ObjectLiteralExpression): boolean =>
  object.properties.some(
    (property) =>
      isPropertyAssignment(property) &&
      SOCIAL_IMAGE_KEYS.has(getStaticPropertyName(property.name) ?? "")
  );

/** Unwraps `(…)`, `… as const`, and `… satisfies T` around an expression. */
const unwrapTypeWrappers = (expression: Expression): Expression => {
  let current = expression;

  while (
    isAsExpression(current) ||
    isParenthesizedExpression(current) ||
    isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }

  return current;
};

/**
 * Finds an `openGraph` or `twitter` object literal that declares `images`
 * itself, so an `images` key from a later, unrelated object cannot pair with
 * an image-less social metadata object.
 */
const findNextSocialImageMetadataLine = (
  file: ParsedSourceFile
): number | undefined => {
  // Cheap text prefilter: skip files without an `openGraph: {` or
  // `twitter: {` that is followed somewhere by an `images:` key.
  if (!NEXT_SOCIAL_METADATA_PATTERN.test(file.content)) {
    return;
  }

  let line: number | undefined;
  const visit = (node: Node): void => {
    if (line !== undefined) {
      return;
    }

    const socialObject =
      isPropertyAssignment(node) &&
      SOCIAL_METADATA_KEYS.has(getStaticPropertyName(node.name) ?? "")
        ? unwrapTypeWrappers(node.initializer)
        : null;

    if (
      socialObject &&
      isObjectLiteralExpression(socialObject) &&
      hasOwnImageProperty(socialObject)
    ) {
      line = getLineNumber(file, node);
      return;
    }

    forEachChild(node, visit);
  };
  visit(file.sourceFile);

  return line;
};

const evaluateAppRouterSocialPreview = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const socialImageFiles = await findFiles(project.rootDir, [
    "app/**/opengraph-image.*",
    "app/**/twitter-image.*",
    "src/app/**/opengraph-image.*",
    "src/app/**/twitter-image.*",
  ]);

  if (socialImageFiles[0]) {
    return pass("Next social image file found.", socialImageFiles[0]);
  }

  const appDir = project.paths.appDir;
  const files = await parseProjectSourceFiles(project);

  for (const file of files) {
    if (appDir) {
      const relativePath = path.relative(appDir, file.filePath);
      const isInsideApp =
        relativePath !== ".." &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath);

      if (!isInsideApp) {
        continue;
      }
    }

    const line = findNextSocialImageMetadataLine(file);

    if (line !== undefined) {
      return pass(
        "Image-backed Open Graph or Twitter metadata found.",
        file.filePath,
        line
      );
    }
  }

  return fail(
    "No App Router image-backed social preview was found.",
    "Add an opengraph-image/twitter-image file or images in Open Graph/Twitter metadata."
  );
};

const evaluatePagesRouterSocialPreview = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const pagesDir = project.paths.pagesDir;
  const files = await getProjectSourceFiles(project);

  for (const file of files) {
    if (pagesDir) {
      const relativePath = path.relative(pagesDir, file.path);
      const isInsidePages =
        relativePath !== ".." &&
        !relativePath.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativePath);

      if (!isInsidePages) {
        continue;
      }
    }

    const line = getTextLineNumber(file.content, TEMPLATE_SOCIAL_IMAGE_PATTERN);

    if (line !== undefined) {
      return pass(
        "Pages Router social preview metadata found.",
        file.path,
        line
      );
    }
  }

  return fail(
    "No Pages Router social preview metadata was found.",
    "Add an og:image or twitter:image meta tag through `next/head`."
  );
};

const evaluateAstroSocialPreview = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const astroFiles = await getAstroSourceFiles(project);

  for (const file of astroFiles) {
    const line = getTextLineNumber(file.content, TEMPLATE_SOCIAL_IMAGE_PATTERN);

    if (line !== undefined) {
      return pass(
        "Social preview image metadata found in an Astro head.",
        file.path,
        line
      );
    }
  }

  return fail(
    "No Open Graph or Twitter image metadata was found.",
    "Add an og:image or twitter:image meta tag with a public image URL to the layout's head."
  );
};

const evaluateTanstackStartSocialPreview = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  for (const file of await getTanstackMetaFiles(project)) {
    const imageEntry = findContentEntry(
      file.entries,
      SOCIAL_IMAGE_META_KEYS,
      SOCIAL_IMAGE_META_NAMES
    );

    if (imageEntry) {
      return pass(
        "Social preview image metadata found in head() meta entries.",
        file.filePath,
        imageEntry.line
      );
    }
  }

  return fail(
    "No Open Graph or Twitter image metadata was found.",
    "Add an og:image or twitter:image meta entry with a public image URL to the root route's head() option."
  );
};

const evaluateInertiaSocialPreview = async (
  project: ProjectDiscovery
): Promise<AuditRuleResult> => {
  const files = await getProjectSourceFiles(project);

  for (const file of files) {
    const line = getTextLineNumber(file.content, TEMPLATE_SOCIAL_IMAGE_PATTERN);

    if (line !== undefined) {
      return pass(
        "Social preview image metadata found in Inertia Head markup.",
        file.path,
        line
      );
    }
  }

  const bladeRootView = project.paths.bladeRootView;
  const bladeDocument = bladeRootView
    ? await readProjectSourceFile(project, bladeRootView)
    : null;
  const bladeLine = bladeDocument
    ? getTextLineNumber(bladeDocument.content, HTML_SOCIAL_IMAGE_PATTERN)
    : undefined;

  if (bladeDocument && bladeLine !== undefined) {
    return pass(
      "Social preview image metadata found in the Blade root view.",
      bladeDocument.path,
      bladeLine
    );
  }

  return fail(
    "No Open Graph or Twitter image metadata was found.",
    "Add an og:image or twitter:image meta tag through Inertia's `<Head>` or the Blade root view."
  );
};

const socialPreviewPresentRule: AuditRule = {
  adapters: ["core"],
  category: "production-polish",
  confidence: "high",
  description: "Checks for an image-backed social sharing preview.",
  id: "social-preview-present",
  maxScore: 2,
  run: async ({ project }) => {
    if (project.versions.next && project.paths.appDir) {
      const appResult = await evaluateAppRouterSocialPreview(project);

      if (appResult.status !== "pass" || !project.paths.pagesDir) {
        return appResult;
      }

      const pagesResult = await evaluatePagesRouterSocialPreview(project);

      if (pagesResult.status !== "pass") {
        return pagesResult;
      }

      const firstEvidence = appResult.evidence?.[0];
      return pass(
        "Both Next router trees configure image-backed social previews.",
        firstEvidence?.filePath,
        firstEvidence?.line
      );
    }

    if (project.versions.next && project.paths.pagesDir) {
      return evaluatePagesRouterSocialPreview(project);
    }

    if (project.versions.astro && project.paths.astroPagesDir) {
      return evaluateAstroSocialPreview(project);
    }

    if (project.versions.inertia && project.paths.inertiaPagesDir) {
      return evaluateInertiaSocialPreview(project);
    }

    if (project.versions.tanstackStart && project.paths.routesDir) {
      return evaluateTanstackStartSocialPreview(project);
    }

    const indexPath = path.join(project.rootDir, "index.html");
    const document = await readProjectSourceFile(project, indexPath);

    if (!document) {
      return notApplicable("No HTML document entry file was found.");
    }

    const line = getTextLineNumber(document.content, HTML_SOCIAL_IMAGE_PATTERN);

    if (line !== undefined) {
      return pass("Social preview image metadata found.", indexPath, line);
    }

    return fail(
      "No Open Graph or Twitter image metadata was found.",
      "Add an og:image or twitter:image meta tag with a public image URL.",
      { filePath: indexPath }
    );
  },
  severity: "info",
  title: "social preview is configured",
};

export { socialPreviewPresentRule };
