import {
  type CommandDefinition,
  isDefinition,
  render,
  renderExample,
  toText,
} from "@copybook/core";
import { describe, expect, it } from "vitest";
// biome-ignore lint/performance/noNamespaceImport: enumerates every exported definition so a new one cannot skip these checks.
import * as cliModule from "../../lib/copybook/cli";
import {
  apply,
  CLI_AGENTS,
  CLI_CATEGORIES,
  CLI_FLAGS,
  CLI_SUBCOMMANDS,
  category,
  checkUi,
  cliTabs,
  EXECUTOR_STYLE_NAMES,
  failUnder,
  json,
  listProjects,
  mcpAdd,
  PACKAGE_MANAGERS,
  prompt,
  run,
  SETUP_FLAGS,
  setupPreCommit,
} from "../../lib/copybook/cli";
// The site's definitions only import @copybook/core; the CLI is imported here
// so renaming a flag in the CLI without updating CLI_FLAGS fails this suite.
import { AGENT_IDS } from "../../packages/cli/src/agent-cli";
import { AUDIT_CATEGORIES, ENGINE_VERSION } from "../../packages/cli/src/audit";
import { createProgram } from "../../packages/cli/src/cli";
import {
  createProject,
  createPromptReport,
} from "../../packages/cli/test/fixtures/prompt-report";

const COMMANDS: readonly CommandDefinition[] = [
  run,
  prompt,
  listProjects,
  checkUi,
  json,
  failUnder,
  category,
  apply,
  setupPreCommit,
  mcpAdd,
];
const CLI_ID_PREFIX = "shadscan.cli.";

// commander is a dependency of packages/cli only, so derive its type.
type Command = ReturnType<typeof createProgram>;

// Hidden options (such as the legacy --check-overflow alias) do not count:
// a flag deprecated with .hideHelp() must fail this check.
const longOptions = (command: Command): string[] =>
  command.options.flatMap((option) =>
    option.long && !option.hidden ? [option.long] : []
  );

const findSubcommand = (program: Command, name: string): Command => {
  const subcommand = program.commands.find(
    (candidate) => candidate.name() === name
  );
  if (!subcommand) {
    throw new Error(`The CLI has no "${name}" subcommand.`);
  }
  return subcommand;
};

describe("Copybook CLI command definitions", () => {
  it("only uses long options the CLI registers", () => {
    const program = createProgram();
    const rootOptions = longOptions(program);
    const setupOptions = longOptions(findSubcommand(program, "setup"));

    for (const flag of Object.values(CLI_FLAGS)) {
      expect(rootOptions, flag).toContain(flag);
    }
    for (const flag of Object.values(SETUP_FLAGS)) {
      expect(setupOptions, flag).toContain(flag);
    }
    for (const name of Object.values(CLI_SUBCOMMANDS)) {
      expect(() => findSubcommand(program, name)).not.toThrow();
    }
  });

  it("offers exactly the categories and agents the CLI accepts", () => {
    expect([...CLI_CATEGORIES]).toEqual([...AUDIT_CATEGORIES]);
    expect([...CLI_AGENTS]).toEqual([...AGENT_IDS]);
  });

  it("covers every shadscan.cli definition exactly once", () => {
    const ids = COMMANDS.map((definition) => definition.id);
    expect(new Set(ids).size).toBe(ids.length);
    const exported = Object.values(cliModule as Record<string, unknown>).filter(
      isDefinition
    );
    expect(exported.map((definition) => definition.id).sort()).toEqual(
      [...ids].sort()
    );
    for (const definition of COMMANDS) {
      expect(isDefinition(definition)).toBe(true);
      expect(definition.kind).toBe("command");
      expect(definition.id.startsWith(CLI_ID_PREFIX)).toBe(true);
      expect(definition.verify).toBe("syntax");
    }
  });

  it("renders every command for every package manager and spelling", () => {
    for (const definition of COMMANDS) {
      for (const packageManager of PACKAGE_MANAGERS) {
        for (const style of EXECUTOR_STYLE_NAMES) {
          const values =
            "packageManager" in definition.params
              ? { packageManager, style, version: "VERSION" }
              : {};
          const text = toText(renderExample(definition, { values }));
          expect(text.length, definition.id).toBeGreaterThan(0);
          expect(text, definition.id).toContain("@shadscan/cli");
          expect(text, definition.id).not.toContain("undefined");
        }
      }
    }
  });

  // One spelling per shipped surface (PLAN-copybook.md, "Drift found while
  // planning"). Slice 5 collapses these, per decision D2.
  it("reproduces each executor spelling shipped today", () => {
    const runText = (
      packageManager: (typeof PACKAGE_MANAGERS)[number],
      style: (typeof EXECUTOR_STYLE_NAMES)[number]
    ) => toText(render(run, { packageManager, style }));

    expect({
      bun: runText("bun", "home"),
      npm: runText("npm", "home"),
      pnpm: runText("pnpm", "home"),
      yarn: runText("yarn", "home"),
    }).toEqual({
      bun: "bunx @shadscan/cli",
      npm: "npx @shadscan/cli",
      pnpm: "pnpm dlx @shadscan/cli",
      yarn: "yarn dlx --package @shadscan/cli shadscan",
    });
    expect(runText("npm", "docs")).toBe("npx --yes @shadscan/cli");
    expect(runText("yarn", "docs")).toBe(
      "yarn dlx --quiet --package @shadscan/cli shadscan"
    );
    expect({
      bun: runText("bun", "canonical"),
      npm: runText("npm", "canonical"),
      pnpm: runText("pnpm", "canonical"),
      yarn: runText("yarn", "canonical"),
    }).toEqual({
      bun: "bunx @shadscan/cli",
      npm: "npx --yes @shadscan/cli",
      pnpm: "pnpm dlx @shadscan/cli",
      yarn: "yarn dlx --package @shadscan/cli shadscan",
    });
    expect(toText(render(setupPreCommit, { mode: "dry-run" }))).toBe(
      "npx --yes @shadscan/cli setup --pre-commit --dry-run"
    );
    expect(toText(render(setupPreCommit, { mode: "yes", style: "docs" }))).toBe(
      "npx --yes @shadscan/cli setup --pre-commit --yes"
    );
    expect(toText(render(mcpAdd))).toBe(
      "claude mcp add shadscan -- npx -y @shadscan/cli mcp"
    );
  });

  // The CLI builds verification.shadscanCommand itself (getShadscanCommand),
  // without depending on Copybook. This keeps its executors and the
  // shadscan.cli.json definition in step, per package manager.
  it("agrees with the CLI's verification.shadscanCommand", () => {
    const shadscanCommand = (
      packageManager: (typeof PACKAGE_MANAGERS)[number] | "unknown"
    ) =>
      createPromptReport(undefined, createProject({ packageManager }))
        .agentHandoff.verification.shadscanCommand;

    for (const packageManager of PACKAGE_MANAGERS) {
      expect(shadscanCommand(packageManager), packageManager).toBe(
        toText(
          render(json, {
            packageManager,
            style: "canonical",
            version: ENGINE_VERSION,
          })
        )
      );
    }
    // An unknown package manager falls back to npm's executor.
    expect(shadscanCommand("unknown")).toBe(shadscanCommand("npm"));
  });

  it("matches the audit prompt's pinned command shapes", () => {
    expect(toText(render(prompt))).toBe("npx --yes @shadscan/cli --prompt");
    expect(toText(render(listProjects, { version: "VERSION" }))).toBe(
      "npx --yes @shadscan/cli@VERSION --list-projects --json"
    );
    expect(
      toText(
        render(checkUi, {
          json: true,
          route: "CONFIRMED_SAME_ORIGIN_PATH",
          url: "CONFIRMED_PAGE_URL",
          version: "VERSION",
        })
      )
    ).toBe(
      "npx --yes @shadscan/cli@VERSION --check-ui CONFIRMED_PAGE_URL --route CONFIRMED_SAME_ORIGIN_PATH --json"
    );
  });

  it("renders all four package-manager tabs with cliTabs", () => {
    expect(cliTabs(run, { style: "home" })).toEqual({
      bun: "bunx @shadscan/cli",
      npm: "npx @shadscan/cli",
      pnpm: "pnpm dlx @shadscan/cli",
      yarn: "yarn dlx --package @shadscan/cli shadscan",
    });
    expect(cliTabs(failUnder, { score: 80, style: "docs" })).toEqual({
      bun: "bunx @shadscan/cli --json --fail-under 80",
      npm: "npx --yes @shadscan/cli --json --fail-under 80",
      pnpm: "pnpm dlx @shadscan/cli --json --fail-under 80",
      yarn: "yarn dlx --quiet --package @shadscan/cli shadscan --json --fail-under 80",
    });
  });
});
