import path from "node:path";
import type { AuditRule, AuditRuleResult } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkIndex, type UiSdkImport } from "../ui-sdk/index";
import { advisory, fail, notApplicable, pass } from "./rule-result";
import {
  getProjectSourceFiles,
  getProjectStyleFiles,
  type SourceFile,
} from "./source-files";

const LAYER_CSS = "@ui-sdk/core/layer.css";
/** `web.css` bundles `layer.css` with UI SDK's default styles. */
const LAYER_SPECIFIERS = new Set([LAYER_CSS, "@ui-sdk/core/web.css"]);
const TAILWIND_SPECIFIER = "tailwindcss";
const LAYER_IMPORT = `@import "${LAYER_CSS}";`;
const TAILWIND_IMPORT = `@import "${TAILWIND_SPECIFIER}"`;
const MAX_STYLESHEETS = 32;
const CSS_COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const NOT_NEWLINE_PATTERN = /[^\n]/g;
const CSS_IMPORT_PATTERN =
  /@import\s+(?:url\(\s*)?["']?([^"'()\s;]+)["']?\s*\)?[^;]*;/g;
/** `import "./globals.css"` or `import styles from "./app.css?url"`. */
const JS_CSS_IMPORT_PATTERN =
  /\bimport\s+(?:[\w$*{}\s,]+\s+from\s+)?["'](\.{1,2}\/[^"'?]+\.css)(?:\?[^"']*)?["']/g;
const CSS_MODULE_PATTERN = /\.module\.css$/;
const ENTRY_EXTENSIONS = ["tsx", "jsx", "ts", "js"];

interface StylesheetImport {
  readonly file: SourceFile;
  readonly line: number;
  readonly specifier: string;
}

interface Stylesheets {
  /** The project's style files, by absolute path. */
  readonly byPath: ReadonlyMap<string, SourceFile>;
  /** The global stylesheets, most likely first. */
  readonly global: readonly SourceFile[];
  readonly modulesOnly: boolean;
}

const toProjectPath = (project: ProjectDiscovery, filePath: string): string =>
  path.relative(project.rootDir, filePath).split(path.sep).join("/");

const getLineAt = (content: string, index: number): number =>
  content.slice(0, index).split("\n").length;

const isLocalSpecifier = (specifier: string): boolean =>
  specifier.startsWith("./") || specifier.startsWith("../");

const isTailwindImport = (specifier: string): boolean =>
  specifier === TAILWIND_SPECIFIER ||
  specifier.startsWith(`${TAILWIND_SPECIFIER}/`);

/** `@import` rules in source order; comments are blanked, keeping lines. */
const readStylesheetImports = (file: SourceFile): StylesheetImport[] => {
  const content = file.content.replace(CSS_COMMENT_PATTERN, (comment) =>
    comment.replace(NOT_NEWLINE_PATTERN, " ")
  );

  return [...content.matchAll(CSS_IMPORT_PATTERN)].map((match) => ({
    file,
    line: getLineAt(content, match.index),
    specifier: match[1] ?? "",
  }));
};

/**
 * Every `@import` a stylesheet applies, depth first through its local
 * imports, so a later index means the import comes later in the cascade.
 */
const flattenStylesheetImports = (
  file: SourceFile,
  byPath: ReadonlyMap<string, SourceFile>,
  visited: Set<string>
): StylesheetImport[] => {
  const filePath = path.resolve(file.path);

  if (visited.has(filePath) || visited.size >= MAX_STYLESHEETS) {
    return [];
  }

  visited.add(filePath);

  return readStylesheetImports(file).flatMap((entry) => {
    const imported = isLocalSpecifier(entry.specifier)
      ? byPath.get(path.resolve(path.dirname(filePath), entry.specifier))
      : undefined;

    return imported
      ? [entry, ...flattenStylesheetImports(imported, byPath, visited)]
      : [entry];
  });
};

const getEntryModulePaths = (project: ProjectDiscovery): string[] => {
  const { appDir, pagesDir, reactRouterRoot, routesDir, viteEntry } =
    project.paths;
  const withExtensions = (dir: string | null, name: string): string[] =>
    dir
      ? ENTRY_EXTENSIONS.map((extension) =>
          path.join(dir, `${name}.${extension}`)
        )
      : [];

  return [
    ...withExtensions(appDir, "layout"),
    ...withExtensions(pagesDir, "_app"),
    ...withExtensions(routesDir, "__root"),
    ...[reactRouterRoot, viteEntry].filter((entry) => entry !== null),
  ].map((entry) => path.resolve(entry));
};

/** Stylesheets the root layout or entry module imports, in import order. */
const getEntryStylesheetPaths = async (
  project: ProjectDiscovery
): Promise<string[]> => {
  const entryPaths = new Set(getEntryModulePaths(project));
  const entries = (await getProjectSourceFiles(project)).filter((file) =>
    entryPaths.has(path.resolve(file.path))
  );

  return entries.flatMap((entry) =>
    [...entry.content.matchAll(JS_CSS_IMPORT_PATTERN)].map((match) =>
      path.resolve(path.dirname(entry.path), match[1] ?? "")
    )
  );
};

const findStylesheets = async (
  project: ProjectDiscovery
): Promise<Stylesheets> => {
  const styleFiles = await getProjectStyleFiles(project);
  const byPath = new Map(
    styleFiles.map((file) => [path.resolve(file.path), file])
  );
  const candidates = [
    ...(project.paths.tailwindCss ? [project.paths.tailwindCss] : []),
    ...(await getEntryStylesheetPaths(project)),
  ].map((candidate) => path.resolve(candidate));
  const global = [...new Set(candidates)]
    .filter((candidate) => !CSS_MODULE_PATTERN.test(candidate))
    .flatMap((candidate) => byPath.get(candidate) ?? []);

  return {
    byPath,
    global,
    modulesOnly:
      styleFiles.length > 0 &&
      styleFiles.every((file) => CSS_MODULE_PATTERN.test(file.path)),
  };
};

interface LayerImport {
  readonly layer: StylesheetImport;
  /** Whether `@import "tailwindcss"` comes before it in the cascade. */
  readonly tailwindAbove: boolean;
}

const locateLayerImport = (
  imports: readonly StylesheetImport[]
): LayerImport | null => {
  const layerIndex = imports.findIndex((entry) =>
    LAYER_SPECIFIERS.has(entry.specifier)
  );
  const layer = imports[layerIndex];

  return layer
    ? {
        layer,
        tailwindAbove: imports
          .slice(0, layerIndex)
          .some((entry) => isTailwindImport(entry.specifier)),
      }
    : null;
};

const findGlobalLayerImport = (
  stylesheets: Stylesheets
): LayerImport | null => {
  for (const stylesheet of stylesheets.global) {
    const found = locateLayerImport(
      flattenStylesheetImports(stylesheet, stylesheets.byPath, new Set())
    );

    if (found) {
      return found;
    }
  }

  return null;
};

/** A layer import in a stylesheet the global ones don't reach. */
const findOtherLayerImport = (stylesheets: Stylesheets): LayerImport | null => {
  for (const file of stylesheets.byPath.values()) {
    const found = locateLayerImport(readStylesheetImports(file));

    if (found) {
      return found;
    }
  }

  return null;
};

const getLayerResult = (
  project: ProjectDiscovery,
  found: LayerImport
): AuditRuleResult => {
  const { layer, tailwindAbove } = found;
  const file = toProjectPath(project, layer.file.path);

  if (tailwindAbove) {
    return advisory(
      `\`${layer.specifier}\` is imported after \`${TAILWIND_IMPORT}\` in the global stylesheet, so Tailwind's layers are declared first.`,
      `Move \`@import "${layer.specifier}";\` above \`${TAILWIND_IMPORT};\` in \`${file}\`.`,
      layer.file.path,
      layer.line
    );
  }

  return pass(
    `\`${file}\` imports \`${layer.specifier}\`.`,
    layer.file.path,
    layer.line
  );
};

const passFromScript = (uiSdkImport: UiSdkImport): AuditRuleResult =>
  pass(
    `\`${uiSdkImport.file}\` imports \`${uiSdkImport.specifier}\`.`,
    uiSdkImport.file,
    uiSdkImport.line
  );

const getMissingResult = (
  project: ProjectDiscovery,
  stylesheets: Stylesheets
): AuditRuleResult => {
  const [stylesheet] = stylesheets.global;

  if (stylesheet) {
    const file = toProjectPath(project, stylesheet.path);
    const hasTailwind = readStylesheetImports(stylesheet).some((entry) =>
      isTailwindImport(entry.specifier)
    );

    return fail(
      `The global stylesheet \`${file}\` doesn't import \`${LAYER_CSS}\`, which UI SDK components need.`,
      `Add \`${LAYER_IMPORT}\` at the top of \`${file}\`${hasTailwind ? `, above \`${TAILWIND_IMPORT};\`` : ""}.`,
      { filePath: stylesheet.path, line: 1 }
    );
  }

  if (stylesheets.modulesOnly) {
    return advisory(
      `The project uses only CSS Modules, so there is no global stylesheet to import \`${LAYER_CSS}\` from.`,
      `Import \`${LAYER_CSS}\` once from the app's entry module (\`import "${LAYER_CSS}";\`).`
    );
  }

  return advisory(
    `No global stylesheet was found, so shadscan can't check that \`${LAYER_CSS}\` is imported.`,
    `Add \`${LAYER_IMPORT}\` at the top of the global stylesheet, or import it from the app's entry module.`
  );
};

const uiSdkLayerCssImportedRule: AuditRule = {
  adapters: ["core"],
  category: "foundation",
  confidence: "low",
  description:
    "Checks that UI SDK apps import @ui-sdk/core/layer.css (or web.css) from the global stylesheet, above Tailwind, or from the app's entry.",
  id: "ui-sdk-layer-css-imported",
  maxScore: 2,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);

    if (index.partInstances.length === 0) {
      return notApplicable("No UI SDK components are rendered.");
    }

    const stylesheets = await findStylesheets(project);
    const globalLayer = findGlobalLayerImport(stylesheets);

    if (globalLayer) {
      return getLayerResult(project, globalLayer);
    }

    const scriptImport = index.imports.find((entry) =>
      LAYER_SPECIFIERS.has(entry.specifier)
    );

    if (scriptImport) {
      return passFromScript(scriptImport);
    }

    const otherLayer = findOtherLayerImport(stylesheets);

    if (otherLayer) {
      return getLayerResult(project, otherLayer);
    }

    return getMissingResult(project, stylesheets);
  },
  severity: "warning",
  title: "UI SDK layer.css is imported",
};

export { uiSdkLayerCssImportedRule };
