import {
  type CommandDefinition,
  defineCommand,
  type Fragment,
  type InputValues,
  type Param,
  type ParamsShape,
  p,
  type Rendered,
  render,
  toText,
} from "@copybook/core";

// Copybook definitions for the @shadscan/cli commands the site shows people.
// This module owns flag spellings and package-manager executors; every
// shadscan.cli.* command is built from them. It must stay importable by the
// site and bundleable by `copybook` (no React, no app-only modules, no import
// of the CLI package itself). See PLAN-copybook.md.
//
// Param values are inserted verbatim, not shell-quoted. Callers pass fixed,
// author-written literals (example paths, URLs, and agent-facing placeholders
// such as CONFIRMED_PAGE_URL that must stay bare text), and the rendered text
// must stay byte-identical to what ships today. Never pass user or
// repository-derived input to these definitions; quote it first if a future
// surface needs to.

const CLI_PACKAGE = "@shadscan/cli";
const CLI_BIN = "shadscan";

/** Long options on the root `shadscan` command. */
const CLI_FLAGS = {
  agent: "--agent",
  apply: "--apply",
  category: "--category",
  checkUi: "--check-ui",
  failUnder: "--fail-under",
  json: "--json",
  listProjects: "--list-projects",
  prompt: "--prompt",
  route: "--route",
} as const;

/** Subcommands of `shadscan`. */
const CLI_SUBCOMMANDS = {
  mcp: "mcp",
  setup: "setup",
} as const;

/** Long options on the `shadscan setup` subcommand. */
const SETUP_FLAGS = {
  dryRun: "--dry-run",
  preCommit: "--pre-commit",
  yes: "--yes",
} as const;

/** Values `--category` accepts; cross-checked against the CLI in tests. */
const CLI_CATEGORIES = [
  "agent-ready",
  "foundation",
  "interaction",
  "states",
  "accessibility",
  "forms",
  "production-polish",
] as const;

/** Values `--agent` accepts; cross-checked against the CLI in tests. */
const CLI_AGENTS = ["claude", "codex", "grok"] as const;

const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
type PackageManager = (typeof PACKAGE_MANAGERS)[number];

// One executor per spelling that ships today, so later slices can move each
// surface onto these definitions without changing a byte. Slice 5 collapses
// them to the CLI's PACKAGE_EXECUTORS spellings (decision D2).
const EXECUTORS = {
  bunx: (spec: string) => `bunx ${spec}`,
  npx: (spec: string) => `npx ${spec}`,
  "npx --yes": (spec: string) => `npx --yes ${spec}`,
  "npx -y": (spec: string) => `npx -y ${spec}`,
  "pnpm dlx": (spec: string) => `pnpm dlx ${spec}`,
  "yarn dlx --package": (spec: string) =>
    `yarn dlx --package ${spec} ${CLI_BIN}`,
  "yarn dlx --quiet --package": (spec: string) =>
    `yarn dlx --quiet --package ${spec} ${CLI_BIN}`,
} as const satisfies Record<string, (spec: string) => string>;
type Executor = keyof typeof EXECUTORS;

// Which executor each surface uses per package manager today.
// - canonical: the CLI's PACKAGE_EXECUTORS (verification.shadscanCommand) and
//   the paste-ready audit prompt.
// - home: the home page get-started tabs, the command menu, and the scan page.
// - docs: getCliCommands() on /docs.
const EXECUTOR_STYLES = {
  canonical: {
    bun: "bunx",
    npm: "npx --yes",
    pnpm: "pnpm dlx",
    yarn: "yarn dlx --package",
  },
  docs: {
    bun: "bunx",
    npm: "npx --yes",
    pnpm: "pnpm dlx",
    yarn: "yarn dlx --quiet --package",
  },
  home: {
    bun: "bunx",
    npm: "npx",
    pnpm: "pnpm dlx",
    yarn: "yarn dlx --package",
  },
} as const satisfies Record<string, Record<PackageManager, Executor>>;
type ExecutorStyle = keyof typeof EXECUTOR_STYLES;
const EXECUTOR_STYLE_NAMES = [
  "canonical",
  "home",
  "docs",
] as const satisfies readonly ExecutorStyle[];

const packageManager = p
  .enum(PACKAGE_MANAGERS)
  .default("npm")
  .describe("Package manager whose executor runs the CLI");
const style = p
  .enum(EXECUTOR_STYLE_NAMES)
  .default("canonical")
  .describe("Which shipped spelling to use; slice 5 removes this");
const version = p
  .string()
  .optional()
  .describe("Exact CLI version, or VERSION as a placeholder");

interface RunValues {
  packageManager: PackageManager;
  style: ExecutorStyle;
  version?: string;
}

/** The executor and package, such as `npx --yes @shadscan/cli@1.2.3`. */
const runCli = ({ packageManager: pm, style: s, version: v }: RunValues) =>
  EXECUTORS[EXECUTOR_STYLES[s][pm]](v ? `${CLI_PACKAGE}@${v}` : CLI_PACKAGE);

const SITE_PLACEMENTS = ["site/home/get-started", "site/docs"];
// The audit prompt embeds these; it shows on home, /docs, and the command menu.
const AUDIT_PROMPT_PLACEMENTS = [...SITE_PLACEMENTS, "site/command-menu"];

const run = defineCommand({
  id: "shadscan.cli.run",
  title: "Scan a project",
  description: "Runs a source audit of the current or given project.",
  placements: [...SITE_PLACEMENTS, "site/scan", "site/command-menu"],
  params: {
    packageManager,
    style,
    version,
    path: p
      .string()
      .optional()
      .describe("Project directory, such as ../my-shadcn-app"),
  },
  template: (t, v): Fragment =>
    v.path ? t`${runCli(v)} ${v.path}` : t`${runCli(v)}`,
});

const prompt = defineCommand({
  id: "shadscan.cli.prompt",
  title: "Print a paste-ready agent prompt",
  placements: AUDIT_PROMPT_PLACEMENTS,
  params: { packageManager, style, version },
  template: (t, v) => t`${runCli(v)} ${CLI_FLAGS.prompt}`,
});

const listProjects = defineCommand({
  id: "shadscan.cli.list-projects",
  title: "List workspace projects as JSON",
  placements: AUDIT_PROMPT_PLACEMENTS,
  params: { packageManager, style, version },
  template: (t, v) =>
    t`${runCli(v)} ${CLI_FLAGS.listProjects} ${CLI_FLAGS.json}`,
});

const checkUi = defineCommand({
  id: "shadscan.cli.check-ui",
  title: "Check rendered UI at a URL",
  placements: AUDIT_PROMPT_PLACEMENTS,
  params: {
    packageManager,
    style,
    version,
    url: p
      .string()
      .example("http://localhost:3000")
      .describe("Target page URL, or a placeholder such as CONFIRMED_PAGE_URL"),
    route: p
      .string()
      .optional()
      .describe("One same-origin route, such as /dashboard"),
    json: p.boolean().default(false).describe("Append --json"),
  },
  template: (t, v): Fragment => {
    const route = v.route ? t` ${CLI_FLAGS.route} ${v.route}` : "";
    const json = v.json ? ` ${CLI_FLAGS.json}` : "";
    return t`${runCli(v)} ${CLI_FLAGS.checkUi} ${v.url}${route}${json}`;
  },
});

const json = defineCommand({
  id: "shadscan.cli.json",
  title: "Print a JSON report",
  placements: ["site/docs"],
  params: { packageManager, style, version },
  template: (t, v) => t`${runCli(v)} ${CLI_FLAGS.json}`,
});

const failUnder = defineCommand({
  id: "shadscan.cli.fail-under",
  title: "Fail below a score",
  placements: ["site/docs"],
  params: {
    packageManager,
    style,
    version,
    score: p.number().example(80).describe("Minimum passing score"),
  },
  template: (t, v) =>
    t`${runCli(v)} ${CLI_FLAGS.json} ${CLI_FLAGS.failUnder} ${v.score}`,
});

const category = defineCommand({
  id: "shadscan.cli.category",
  title: "Scan one category",
  placements: ["site/docs"],
  params: {
    packageManager,
    style,
    version,
    category: p.enum(CLI_CATEGORIES).example("accessibility"),
  },
  template: (t, v) => t`${runCli(v)} ${CLI_FLAGS.category} ${v.category}`,
});

const apply = defineCommand({
  id: "shadscan.cli.apply",
  title: "Hand the fix to a coding agent",
  placements: ["site/docs"],
  params: {
    packageManager,
    style,
    version,
    agent: p.enum(CLI_AGENTS).example("codex"),
  },
  template: (t, v) =>
    t`${runCli(v)} ${CLI_FLAGS.apply} ${CLI_FLAGS.agent} ${v.agent}`,
});

const setupPreCommit = defineCommand({
  id: "shadscan.cli.setup-pre-commit",
  title: "Set up the pre-commit hook",
  placements: ["site/docs"],
  params: {
    packageManager,
    style,
    version,
    mode: p
      .enum(["dry-run", "yes"])
      .example("yes")
      .describe("Preview the plan, or apply it without prompting"),
  },
  template: (t, v) => {
    const mode = v.mode === "yes" ? SETUP_FLAGS.yes : SETUP_FLAGS.dryRun;
    return t`${runCli(v)} ${CLI_SUBCOMMANDS.setup} ${SETUP_FLAGS.preCommit} ${mode}`;
  },
});

const mcpAdd = defineCommand({
  id: "shadscan.cli.mcp-add",
  title: "Add the shadscan MCP server to Claude Code",
  placements: ["site/docs"],
  template: (t) =>
    t`claude mcp add ${CLI_BIN} -- ${EXECUTORS["npx -y"](CLI_PACKAGE)} ${CLI_SUBCOMMANDS.mcp}`,
});

type CliTabProps = Record<PackageManager, string>;

type RequiredKeys<T> = {
  [K in keyof T]-?: object extends Pick<T, K> ? never : K;
}[keyof T];

type ParamsWithPackageManager = ParamsShape & {
  readonly packageManager: Param<
    PackageManager,
    "optional" | "required",
    "present"
  >;
};

type CliTabValues<S extends ParamsWithPackageManager> = Omit<
  InputValues<S>,
  "packageManager"
>;

type CliTabsArgs<S extends ParamsWithPackageManager> =
  RequiredKeys<CliTabValues<S>> extends never
    ? [values?: CliTabValues<S>]
    : [values: CliTabValues<S>];

/**
 * Renders a package-manager-aware command definition into the
 * `{ bun, npm, pnpm, yarn }` props `CodeBlockCommand` expects.
 */
const cliTabs = <S extends ParamsWithPackageManager>(
  definition: CommandDefinition<S>,
  ...[values]: CliTabsArgs<S>
): CliTabProps => {
  const renderCommand = render as (
    target: CommandDefinition<S>,
    input: Readonly<Record<string, unknown>>
  ) => Rendered;
  const renderFor = (pm: PackageManager) =>
    toText(renderCommand(definition, { ...values, packageManager: pm }));

  return {
    bun: renderFor("bun"),
    npm: renderFor("npm"),
    pnpm: renderFor("pnpm"),
    yarn: renderFor("yarn"),
  };
};

export type { CliTabProps, Executor, ExecutorStyle, PackageManager };
// Export each definition by name only; an array of them would become the
// snapshot `source` and hide the export names.
export {
  apply,
  CLI_AGENTS,
  CLI_BIN,
  CLI_CATEGORIES,
  CLI_FLAGS,
  CLI_PACKAGE,
  CLI_SUBCOMMANDS,
  category,
  checkUi,
  cliTabs,
  EXECUTOR_STYLE_NAMES,
  EXECUTOR_STYLES,
  EXECUTORS,
  failUnder,
  json,
  listProjects,
  mcpAdd,
  PACKAGE_MANAGERS,
  prompt,
  run,
  SETUP_FLAGS,
  setupPreCommit,
};
