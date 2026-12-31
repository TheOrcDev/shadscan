import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodeUnits } from "../src/deterministic-order";
import {
  type UiSdkAgentKey,
  type UiSdkComponent,
  type UiSdkManifest,
  UiSdkManifestSchema,
} from "../src/ui-sdk/manifest-schema";

const UI_SDK_MANIFEST_PATH = fileURLToPath(
  new URL("../src/ui-sdk/manifest.generated.json", import.meta.url)
);
const UI_SDK_MANIFEST_LABEL = "packages/cli/src/ui-sdk/manifest.generated.json";

const REACT_PACKAGE = "@ui-sdk/react";
const CORE_PACKAGE = "@ui-sdk/core";
const COMPONENT_DOCS_DIR = "docs/components";
const AGENTS_DOC = "docs/agents.md";
const AGENT_KEYS_SECTION = "In ui-sdk's Components";

const TITLE_PATTERN = /^# (.+)$/m;
const SECTION_PATTERN = /^## (.+)$/;
const SUBSECTION_PATTERN = /^### (.+)$/;
const FENCE_PATTERN = /^```/;
const TREE_LINE_PATTERN = /^([\s│├└─]*)([A-Z][A-Za-z0-9]*)$/;
const HEADING_LIST_SEPARATOR = /, | and /;
const PART_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;
const DATA_SLOT_PATTERN = /^`\[data-slot="([a-z0-9-]+)"\]`$/;
const DATA_ATTRIBUTE_PATTERN = /^- `(data-[a-z0-9-]+)`/;
const EXPORT_LIST_PATTERN = /^export \{([^}]*)\}/gm;
const EXPORT_DECLARATION_PATTERN =
  /^export declare (?:const|function) ([A-Z]\w*)/gm;
/** A body row: the component's title and its `agent` object literal. */
const TABLE_ROW_PATTERN = /^\|\s*([^|]+?)\s*\|\s*`(\{[^`]+\})`\s*\|$/;
const AGENT_KEY_NAME_PATTERN = /(?:^\{|,)\s*(\w+):/g;
const AGENT_ACTIONS_PATTERN = /\bactions:\s*\[([^\]]*)\]/;
const QUOTED_STRING_PATTERN = /"([^"]+)"/g;
const PRERELEASE_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)-/;
const STABLE_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

const AGENT_KEY_FLAG_PATTERNS = {
  closed: /\bclosed:\s*true\b/,
  reveals: /\breveals:\s*true\b/,
  secret: /\bsecret:\s*true\b/,
} as const;
const AGENT_KEY_SHOWN_PATTERN = /\bshown:/;
const KNOWN_AGENT_KEYS = new Set([
  "actions",
  ...Object.keys(AGENT_KEY_FLAG_PATTERNS),
  "shown",
]);

interface PackageManifest {
  exports: Record<string, { types?: string } | string>;
  version: string;
}

interface TreeEdge {
  name: string;
  parent: string | null;
}

interface ParsedComponentDoc {
  dataAttributes: Map<string, string[]>;
  dataSlots: Map<string, string>;
  title: string;
  treeEdges: TreeEdge[];
}

const sortStrings = (values: Iterable<string>): string[] =>
  [...new Set(values)].sort(compareCodeUnits);

const sortRecord = <Value>(
  entries: Iterable<[string, Value]>
): Record<string, Value> =>
  Object.fromEntries(
    [...entries].sort(([left], [right]) => compareCodeUnits(left, right))
  );

const resolvePackageRoot = (packageName: string): string =>
  path.dirname(
    createRequire(import.meta.url).resolve(`${packageName}/package.json`)
  );

const readPackageManifest = async (root: string): Promise<PackageManifest> =>
  JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

/** `./dialog` → `@ui-sdk/react/dialog`; `.` → `@ui-sdk/core`. */
const toSpecifier = (packageName: string, subpath: string): string =>
  subpath === "." ? packageName : `${packageName}/${subpath.slice(2)}`;

/** Every public import specifier, leaving out the `./package.json` metadata. */
const listEntries = (
  packageName: string,
  manifest: PackageManifest
): string[] =>
  sortStrings(
    Object.keys(manifest.exports)
      .filter((subpath) => subpath !== "./package.json")
      .map((subpath) => toSpecifier(packageName, subpath))
  );

/**
 * The PascalCase values an entry's type declarations export: its parts. The
 * declarations are the import surface, so they are authoritative where the
 * docs' headings leave a part out (`SelectGroup`) or name something that
 * isn't one (a drawer's internal `Viewport`).
 */
const parseExportedPartNames = (declarations: string): Set<string> => {
  const names = new Set<string>();

  for (const match of declarations.matchAll(EXPORT_LIST_PATTERN)) {
    for (const specifier of (match[1] as string).split(",")) {
      const name = specifier.trim().split(" as ").pop()?.trim() ?? "";

      if (!name.startsWith("type ") && PART_NAME_PATTERN.test(name)) {
        names.add(name);
      }
    }
  }

  for (const match of declarations.matchAll(EXPORT_DECLARATION_PATTERN)) {
    names.add(match[1] as string);
  }

  return names;
};

/** Splits a document into its `## ` sections, keyed by heading. */
const splitSections = (markdown: string): Map<string, string[]> => {
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;

  for (const line of markdown.split("\n")) {
    const heading = SECTION_PATTERN.exec(line);

    if (heading) {
      current = [];
      sections.set(heading[1] as string, current);
    } else {
      current?.push(line);
    }
  }

  return sections;
};

/**
 * Reads the text trees in a Composition section. Each fenced block holds one
 * or more trees separated by blank lines; a node's parent is the nearest line
 * above it with a smaller indent.
 */
const parseCompositionTrees = (lines: readonly string[]): TreeEdge[] => {
  const edges: TreeEdge[] = [];
  let inFence = false;
  let stack: { indent: number; name: string }[] = [];

  for (const line of lines) {
    if (FENCE_PATTERN.test(line)) {
      inFence = !inFence;
      stack = [];
      continue;
    }

    if (!inFence) {
      continue;
    }

    if (line.trim() === "") {
      stack = [];
      continue;
    }

    const match = TREE_LINE_PATTERN.exec(line.trimEnd());

    if (!match) {
      throw new Error(`Unrecognized Composition tree line: ${line}`);
    }

    const indent = (match[1] as string).length;
    const name = match[2] as string;

    while (stack.length > 0 && (stack.at(-1)?.indent ?? 0) >= indent) {
      stack.pop();
    }

    edges.push({ name, parent: stack.at(-1)?.name ?? null });
    stack.push({ indent, name });
  }

  return edges;
};

const parseHeadingParts = (heading: string): string[] =>
  heading
    .split(HEADING_LIST_SEPARATOR)
    .filter((name) => PART_NAME_PATTERN.test(name));

/** Reads each `### Part` block of a Data Attributes section. */
const parseDataAttributes = (
  lines: readonly string[]
): Pick<ParsedComponentDoc, "dataAttributes" | "dataSlots"> => {
  const dataAttributes = new Map<string, string[]>();
  const dataSlots = new Map<string, string>();
  let parts: string[] = [];

  for (const line of lines) {
    const heading = SUBSECTION_PATTERN.exec(line);

    if (heading) {
      parts = parseHeadingParts(heading[1] as string);
      continue;
    }

    const slot = DATA_SLOT_PATTERN.exec(line);

    if (slot && parts.length === 1) {
      dataSlots.set(parts[0] as string, slot[1] as string);
    }

    const attribute = DATA_ATTRIBUTE_PATTERN.exec(line);

    for (const part of attribute ? parts : []) {
      dataAttributes.set(part, [
        ...(dataAttributes.get(part) ?? []),
        attribute?.[1] as string,
      ]);
    }
  }

  return { dataAttributes, dataSlots };
};

const parseComponentDoc = (markdown: string): ParsedComponentDoc => {
  const title = TITLE_PATTERN.exec(markdown)?.[1];

  if (!title) {
    throw new Error("A component page has no `# Title` heading.");
  }

  const sections = splitSections(markdown);

  return {
    ...parseDataAttributes(sections.get("Data Attributes") ?? []),
    title,
    treeEdges: parseCompositionTrees(sections.get("Composition") ?? []),
  };
};

const parseAgentKey = (source: string): UiSdkAgentKey => {
  for (const match of source.matchAll(AGENT_KEY_NAME_PATTERN)) {
    if (!KNOWN_AGENT_KEYS.has(match[1] as string)) {
      throw new Error(
        `Unknown agent key \`${match[1]}\` in \`${source}\`; teach the manifest generator about it.`
      );
    }
  }

  const actions = AGENT_ACTIONS_PATTERN.exec(source)?.[1] ?? "";

  return {
    actions: [...actions.matchAll(QUOTED_STRING_PATTERN)].map(
      (match) => match[1] as string
    ),
    closed: AGENT_KEY_FLAG_PATTERNS.closed.test(source),
    reveals: AGENT_KEY_FLAG_PATTERNS.reveals.test(source),
    secret: AGENT_KEY_FLAG_PATTERNS.secret.test(source),
    shown: AGENT_KEY_SHOWN_PATTERN.test(source),
    source,
  };
};

/** The "In ui-sdk's Components" table, keyed by component title. */
const parseAgentKeyTable = (agentsDoc: string): Map<string, UiSdkAgentKey> => {
  const lines = splitSections(agentsDoc).get(AGENT_KEYS_SECTION);

  if (!lines) {
    throw new Error(
      `docs/agents.md has no "## ${AGENT_KEYS_SECTION}" section.`
    );
  }

  const keys = new Map<string, UiSdkAgentKey>();

  for (const line of lines) {
    const row = TABLE_ROW_PATTERN.exec(line.trim());

    if (row) {
      keys.set(row[1] as string, parseAgentKey(row[2] as string));
    }
  }

  if (keys.size === 0) {
    throw new Error(`The "${AGENT_KEYS_SECTION}" table has no rows.`);
  }

  return keys;
};

/**
 * The `@ui-sdk/react` versions the manifest-driven rules trust (plan decision
 * D5). UI SDK is in beta and ships every few days, and part names can change
 * between betas, so the range starts at the version the manifest was
 * generated from: an older beta may lack parts the manifest lists. It stays
 * open over later prereleases of the same tuple (`0.1.0-beta.25`,
 * `0.1.0-rc.1`), because pinning one exact beta would mark every project
 * unsupported within days of each upstream release, and a bump of the pinned
 * devDependency re-runs the overlay's consistency tests. It ends before the
 * stable release (`<0.1.0`), which is the point where upstream promises a
 * contract and the manifest must be regenerated and reviewed. Once UI SDK is
 * stable, the range follows the caret rule for the same reason.
 */
const deriveSupportedRange = (version: string): string => {
  const prerelease = PRERELEASE_VERSION_PATTERN.exec(version);

  if (prerelease) {
    return `>=${version} <${prerelease[1]}.${prerelease[2]}.${prerelease[3]}`;
  }

  const stable = STABLE_VERSION_PATTERN.exec(version);

  if (!stable) {
    throw new Error(`Unexpected @ui-sdk/react version: ${version}`);
  }

  const [major, minor] = [Number(stable[1]), Number(stable[2])];

  return major === 0
    ? `>=${version} <0.${minor + 1}.0-0`
    : `>=${version} <${major + 1}.0.0-0`;
};

const declarationsPathOf = (
  root: string,
  manifest: PackageManifest,
  entry: string
): string => {
  const target = manifest.exports[`./${entry}`];
  const types = typeof target === "string" ? undefined : target?.types;

  if (!types) {
    throw new Error(
      `${REACT_PACKAGE}/${entry} has a docs page but no typed export.`
    );
  }

  return path.join(root, types);
};

interface ComponentSource {
  doc: ParsedComponentDoc;
  entry: string;
  parts: Set<string>;
}

const readComponentSources = async (
  reactRoot: string,
  manifest: PackageManifest
): Promise<ComponentSource[]> => {
  const docsDir = path.join(reactRoot, COMPONENT_DOCS_DIR);
  const files = (await readdir(docsDir))
    .filter((file) => file.endsWith(".md"))
    .sort(compareCodeUnits);

  return Promise.all(
    files.map(async (file) => {
      const entry = file.slice(0, -".md".length);
      const [markdown, declarations] = await Promise.all([
        readFile(path.join(docsDir, file), "utf8"),
        readFile(declarationsPathOf(reactRoot, manifest, entry), "utf8"),
      ]);
      const parts = parseExportedPartNames(declarations);

      if (parts.size === 0) {
        throw new Error(`${REACT_PACKAGE}/${entry} exports no parts.`);
      }

      return { doc: parseComponentDoc(markdown), entry, parts };
    })
  );
};

/**
 * Every tree node must be a part of this entry or of another one (a Field
 * holds an `Input`); anything else means the docs and the exports drifted.
 */
const assertTreeNodesExported = (sources: readonly ComponentSource[]): void => {
  const allParts = new Set(sources.flatMap(({ parts }) => [...parts]));

  for (const { doc, entry } of sources) {
    for (const { name } of doc.treeEdges) {
      if (!allParts.has(name)) {
        throw new Error(
          `The ${REACT_PACKAGE}/${entry} Composition tree draws \`${name}\`, which no entry exports.`
        );
      }
    }
  }
};

const buildComponent = (
  { doc, parts }: ComponentSource,
  agentKey: UiSdkAgentKey | undefined
): UiSdkComponent => {
  const ownEdges = doc.treeEdges.filter(({ name }) => parts.has(name));
  const parents = new Map<string, string[]>();

  for (const { name, parent } of ownEdges) {
    parents.set(name, [
      ...(parents.get(name) ?? []),
      ...(parent ? [parent] : []),
    ]);
  }

  const ownPart = ([part]: [string, unknown]): boolean => parts.has(part);

  return {
    ...(agentKey ? { agentKey } : {}),
    dataAttributes: sortRecord(
      [...doc.dataAttributes]
        .filter(ownPart)
        .map(([part, attributes]) => [part, sortStrings(attributes)])
    ),
    dataSlots: sortRecord([...doc.dataSlots].filter(ownPart)),
    parents: sortRecord(
      [...parents].map(([part, partParents]) => [
        part,
        sortStrings(partParents),
      ])
    ),
    parts: sortStrings(parts),
    roots: sortStrings(
      ownEdges.filter(({ parent }) => parent === null).map(({ name }) => name)
    ),
    title: doc.title,
  };
};

const attachAgentKeys = (
  sources: readonly ComponentSource[],
  agentKeys: Map<string, UiSdkAgentKey>
): Map<string, UiSdkAgentKey> => {
  const byEntry = new Map<string, UiSdkAgentKey>();

  for (const [title, agentKey] of agentKeys) {
    const source = sources.find(({ doc }) => doc.title === title);

    if (!source) {
      throw new Error(
        `The agent key table names "${title}", which no component page is titled.`
      );
    }

    byEntry.set(source.entry, agentKey);
  }

  return byEntry;
};

interface UiSdkPackageRoots {
  coreRoot: string;
  reactRoot: string;
}

const resolveUiSdkPackageRoots = (): UiSdkPackageRoots => ({
  coreRoot: resolvePackageRoot(CORE_PACKAGE),
  reactRoot: resolvePackageRoot(REACT_PACKAGE),
});

const buildUiSdkManifest = async ({
  coreRoot,
  reactRoot,
}: UiSdkPackageRoots): Promise<UiSdkManifest> => {
  const [reactManifest, coreManifest, agentsDoc] = await Promise.all([
    readPackageManifest(reactRoot),
    readPackageManifest(coreRoot),
    readFile(path.join(reactRoot, AGENTS_DOC), "utf8"),
  ]);

  if (reactManifest.version !== coreManifest.version) {
    throw new Error(
      `${REACT_PACKAGE}@${reactManifest.version} and ${CORE_PACKAGE}@${coreManifest.version} must be pinned to the same version.`
    );
  }

  const entries = listEntries(REACT_PACKAGE, reactManifest);
  const sources = await readComponentSources(reactRoot, reactManifest);

  for (const { entry } of sources) {
    if (!entries.includes(`${REACT_PACKAGE}/${entry}`)) {
      throw new Error(
        `${REACT_PACKAGE}/${entry} has a docs page but no entry.`
      );
    }
  }

  assertTreeNodesExported(sources);

  const agentKeys = attachAgentKeys(sources, parseAgentKeyTable(agentsDoc));

  return UiSdkManifestSchema.parse({
    components: sortRecord(
      sources.map((source) => [
        `${REACT_PACKAGE}/${source.entry}`,
        buildComponent(source, agentKeys.get(source.entry)),
      ])
    ),
    coreEntries: listEntries(CORE_PACKAGE, coreManifest),
    entries,
    supportedRange: deriveSupportedRange(reactManifest.version),
    version: reactManifest.version,
  });
};

const renderUiSdkManifest = (manifest: UiSdkManifest): string =>
  `${JSON.stringify(manifest, null, 2)}\n`;

/** The stale-manifest message, or `null` when the file matches `expected`. */
const findStaleUiSdkManifest = async (
  manifestPath: string,
  expected: string
): Promise<string | null> => {
  const current = await readFile(manifestPath, "utf8").catch(() => "");

  return current === expected
    ? null
    : `${UI_SDK_MANIFEST_LABEL} is stale. Run \`pnpm docs:ui-sdk\` and commit the result.`;
};

export {
  buildUiSdkManifest,
  deriveSupportedRange,
  findStaleUiSdkManifest,
  parseCompositionTrees,
  renderUiSdkManifest,
  resolveUiSdkPackageRoots,
  UI_SDK_MANIFEST_LABEL,
  UI_SDK_MANIFEST_PATH,
};
