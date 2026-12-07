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
  CLI_PACKAGE,
  CLI_SUBCOMMANDS,
  category,
  checkUi,
  cliTabs,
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
} from "../../lib/copybook/cli";
// The site's definitions only import @copybook/core; the CLI is imported here
// so renaming a flag in the CLI without updating CLI_FLAGS fails this suite.
import { AGENT_IDS } from "../../packages/cli/src/agent-cli";
import {
  AUDIT_CATEGORIES,
  AuditReportSchema,
  ENGINE_VERSION,
} from "../../packages/cli/src/audit";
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
const PACKAGE_SPEC = "\0spec\0";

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

  it("renders every command for every package manager", () => {
    for (const definition of COMMANDS) {
      for (const packageManager of PACKAGE_MANAGERS) {
        const takesPackageManager = "packageManager" in definition.params;
        const values = takesPackageManager
          ? { packageManager, version: "VERSION" }
          : {};
        const text = toText(renderExample(definition, { values }));
        expect(text.length, definition.id).toBeGreaterThan(0);
        expect(text, definition.id).toContain("@shadscan/cli");
        expect(text, definition.id).not.toContain("undefined");
        if (takesPackageManager) {
          const executor = EXECUTORS[packageManager](`${CLI_PACKAGE}@VERSION`);
          expect(text.startsWith(executor), definition.id).toBe(true);
        }
      }
    }
  });

  // One spelling per package manager, the CLI's PACKAGE_EXECUTORS
  // (decision D2, PLAN-copybook.md slice 5).
  it("uses one canonical executor spelling per package manager", () => {
    expect(cliTabs(run)).toEqual({
      bun: "bunx @shadscan/cli",
      npm: "npx --yes @shadscan/cli",
      pnpm: "pnpm dlx @shadscan/cli",
      yarn: "yarn dlx --package @shadscan/cli shadscan",
    });
    expect(toText(render(run, { path: "/path/to/app" }))).toBe(
      "npx --yes @shadscan/cli /path/to/app"
    );
    expect(toText(render(setupPreCommit, { mode: "dry-run" }))).toBe(
      "npx --yes @shadscan/cli setup --pre-commit --dry-run"
    );
    expect(toText(render(setupPreCommit, { mode: "yes" }))).toBe(
      "npx --yes @shadscan/cli setup --pre-commit --yes"
    );
    expect(toText(render(mcpAdd))).toBe(
      "claude mcp add shadscan -- npx --yes @shadscan/cli mcp"
    );
  });

  // The CLI builds verification.shadscanCommand itself (getShadscanCommand
  // over its private PACKAGE_EXECUTORS), without depending on Copybook.
  // PACKAGE_EXECUTORS is not exported, and exporting it would change the
  // published package, so each executor is recovered from the command the
  // CLI builds for a report with that package manager.
  const shadscanCommand = (
    packageManager: (typeof PACKAGE_MANAGERS)[number] | "unknown"
  ) =>
    createPromptReport(undefined, createProject({ packageManager }))
      .agentHandoff.verification.shadscanCommand;

  const cliExecutor = (
    packageManager: (typeof PACKAGE_MANAGERS)[number] | "unknown"
  ): string => {
    const command = shadscanCommand(packageManager);
    const pinnedSpec = `${CLI_PACKAGE}@${ENGINE_VERSION}`;
    const jsonSuffix = ` ${CLI_FLAGS.json}`;
    expect(command, packageManager).toContain(pinnedSpec);
    expect(command.endsWith(jsonSuffix), packageManager).toBe(true);
    return command
      .slice(0, -jsonSuffix.length)
      .replace(pinnedSpec, PACKAGE_SPEC);
  };

  it("spells every executor exactly as the CLI's PACKAGE_EXECUTORS", () => {
    // Every package manager the CLI reports, except "unknown" (which falls
    // back to npm below), needs a site executor, and the site has no extras.
    const cliPackageManagers = AuditReportSchema.shape.packageManager.options
      .filter((packageManager) => packageManager !== "unknown")
      .sort();
    expect(Object.keys(EXECUTORS).sort()).toEqual(cliPackageManagers);
    expect([...PACKAGE_MANAGERS].sort()).toEqual(cliPackageManagers);
    for (const packageManager of PACKAGE_MANAGERS) {
      expect(EXECUTORS[packageManager](PACKAGE_SPEC), packageManager).toBe(
        cliExecutor(packageManager)
      );
    }
    // An unknown package manager falls back to npm's executor.
    expect(cliExecutor("unknown")).toBe(EXECUTORS.npm(PACKAGE_SPEC));
  });

  it("agrees with the CLI's verification.shadscanCommand", () => {
    for (const packageManager of PACKAGE_MANAGERS) {
      expect(shadscanCommand(packageManager), packageManager).toBe(
        toText(render(json, { packageManager, version: ENGINE_VERSION }))
      );
    }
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
    expect(cliTabs(failUnder, { score: 80 })).toEqual({
      bun: "bunx @shadscan/cli --json --fail-under 80",
      npm: "npx --yes @shadscan/cli --json --fail-under 80",
      pnpm: "pnpm dlx @shadscan/cli --json --fail-under 80",
      yarn: "yarn dlx --package @shadscan/cli shadscan --json --fail-under 80",
    });
  });
});
