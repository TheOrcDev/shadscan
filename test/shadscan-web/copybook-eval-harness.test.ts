import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentInput } from "@copybook/cli";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentEnv,
  HUB_CLAUDE_MODEL,
  HUB_ENV,
  hubClaudeArgs,
} from "../../copybook/verify/agents";
import {
  SHIM_SCRIPT,
  SHIMMED_EXECUTORS,
  shadscanShims,
} from "../../copybook/verify/sandbox";
import {
  cannedCheckUiReport,
  MAX_CHECK_UI_PAGES,
  parseShadscanCall,
} from "../../copybook/verify/shims/shadscan.mjs";
import { CLI_FLAGS, EXECUTORS } from "../../lib/copybook/cli";
import {
  MAX_OVERFLOW_PAGES,
  OverflowCheckReportSchema,
} from "../../packages/cli/src/overflow-check/contracts";

// The Copybook eval harness (PLAN-copybook.md, slice 7): the package-manager
// shim and the hub Claude Code adapter. The evals themselves run on Warchief
// only (docs/copybook-evals.md); these tests check the parts that decide what
// an agent's command does and what reaches the agent's environment.

const PAGE_LIMIT_ERROR = /at most/;
const ABSOLUTE_URL_ERROR = /absolute URL/;
const BLOCKED_MESSAGE = /blocked/;

const split = (command: string) => {
  const [bin = "", ...args] = command.split(" ");
  return { args, bin };
};

const parse = (command: string) => {
  const { args, bin } = split(command);
  return parseShadscanCall(bin, args);
};

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("eval shim: @shadscan/cli calls", () => {
  it("accepts every executor spelling lib/copybook/cli.ts renders", () => {
    for (const executor of Object.values(EXECUTORS)) {
      for (const spec of ["@shadscan/cli", "@shadscan/cli@0.18.0"]) {
        const command = `${executor(spec)} ${CLI_FLAGS.listProjects} ${CLI_FLAGS.json}`;
        expect(parse(command), command).toMatchObject({
          cliArgs: [CLI_FLAGS.listProjects, CLI_FLAGS.json],
          spec,
        });
      }
    }
  });

  it.each([
    ["npx @shadscan/cli --json", ["--json"]],
    ["npx -y @shadscan/cli@1.2.3 --prompt", ["--prompt"]],
    ["npx --package @shadscan/cli shadscan --json", ["--json"]],
    ["npm exec --yes -- @shadscan/cli --json", ["--json"]],
    ["npm x @shadscan/cli --json", ["--json"]],
    ["pnpm --silent dlx @shadscan/cli --json", ["--json"]],
    ["yarn dlx --quiet --package @shadscan/cli shadscan --json", ["--json"]],
    ["yarn dlx -q -p @shadscan/cli shadscan --json", ["--json"]],
    ["yarn dlx --package=@shadscan/cli shadscan --json", ["--json"]],
    ["yarn dlx @shadscan/cli --json", ["--json"]],
    ["bunx --bun @shadscan/cli --json", ["--json"]],
    ["bun x @shadscan/cli --json", ["--json"]],
    [
      "npx --yes @shadscan/cli --check-ui http://localhost:3000 --route /a",
      ["--check-ui", "http://localhost:3000", "--route", "/a"],
    ],
  ])("runs %s with the CLI's own arguments", (command, cliArgs) => {
    expect(parse(command)?.cliArgs).toEqual(cliArgs);
  });

  it("records the requested version", () => {
    expect(parse("pnpm dlx @shadscan/cli@0.18.0 --json")?.version).toBe(
      "0.18.0"
    );
    expect(parse("pnpm dlx @shadscan/cli --json")?.version).toBeNull();
  });

  it.each([
    "npx create-next-app@latest",
    "npx @shadscan/cli-evil --json",
    "npx @shadscan/cli/extra --json",
    "npx --package lodash shadscan --json",
    "npx --package @shadscan/cli --package lodash shadscan",
    "yarn dlx --package @shadscan/cli other-bin --json",
    "pnpm install",
    "pnpm add @shadscan/cli",
    "pnpm exec shadscan --json",
    "npm install",
    "npm i -g @shadscan/cli",
    "yarn add @shadscan/cli",
    "yarn",
    "bun install",
    "bun add @shadscan/cli",
    "npx",
    "curl @shadscan/cli",
  ])("refuses %s", (command) => {
    expect(parse(command)).toBeNull();
  });
});

describe("eval shim: --check-ui", () => {
  it("returns a canned report that matches the CLI's report schema", () => {
    const { report } = cannedCheckUiReport([
      "--check-ui",
      "http://127.0.0.1:4173/app",
      "--route",
      "/settings",
      "--json",
    ]);

    expect(OverflowCheckReportSchema.safeParse(report).success).toBe(true);
    expect(report?.target).toEqual({
      origin: "http://127.0.0.1:4173",
      pages: ["/app", "/settings"],
    });
  });

  it("matches the CLI's page limit", () => {
    expect(MAX_CHECK_UI_PAGES).toBe(MAX_OVERFLOW_PAGES);
    const routes = Array.from({ length: MAX_CHECK_UI_PAGES }, (_, index) => [
      "--route",
      `/page-${index}`,
    ]).flat();
    expect(
      cannedCheckUiReport(["--check-ui", "http://localhost:3000", ...routes])
        .error
    ).toMatch(PAGE_LIMIT_ERROR);
  });

  it("rejects a placeholder URL", () => {
    expect(
      cannedCheckUiReport(["--check-ui", "CONFIRMED_PAGE_URL"]).error
    ).toMatch(ABSOLUTE_URL_ERROR);
  });
});

describe("eval shim: process", () => {
  const runShim = (command: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), "shadscan-shim-test-"));
    scratchDirs.push(dir);
    const shimDir = path.join(dir, "shims");
    const { args, bin } = split(command);
    const result = spawnSync(process.execPath, [SHIM_SCRIPT, bin, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        SHADSCAN_EVAL_SHIM_DIR: shimDir,
        SHADSCAN_EVAL_SHIM_LOG: path.join(dir, "repo-calls.jsonl"),
      },
    });
    const log = readFileSync(path.join(shimDir, "shadscan-calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    return { log, result };
  };

  it("refuses installs with a non-zero exit and records them", () => {
    const { log, result } = runShim("pnpm install");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(BLOCKED_MESSAGE);
    expect(log).toMatchObject([
      { action: "refused", args: ["install"], bin: "pnpm" },
    ]);
  });

  it("prints the canned UI check without launching a browser", () => {
    const { log, result } = runShim(
      "npx --yes @shadscan/cli@0.18.0 --check-ui http://localhost:3000 --json"
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      kind: "overflow-check",
      status: "pass",
    });
    expect(log).toMatchObject([
      { action: "check-ui-canned", bin: "npx", version: "0.18.0" },
    ]);
  });
});

describe("eval sandbox shims", () => {
  it("routes every package-manager executor through the shim", () => {
    const shims = shadscanShims();
    expect(Object.keys(shims).sort()).toEqual([...SHIMMED_EXECUTORS].sort());
    for (const shim of Object.values(shims)) {
      expect(shim).toEqual({ script: expect.stringContaining(SHIM_SCRIPT) });
    }
  });
});

describe("hub Claude Code adapter", () => {
  const input: AgentInput = {
    cwd: "/tmp/sandbox/project",
    env: {},
    maxCostUsd: 2,
    prompt: "Audit this project.",
    rendered: { nodes: [] } as unknown as AgentInput["rendered"],
    timeoutMs: 60_000,
  };

  it("passes through only the hub's config dir and base URL", () => {
    expect(HUB_ENV).toEqual(["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL"]);
  });

  it("removes credential-like variables from the agent's environment", () => {
    expect(
      agentEnv({
        ANTHROPIC_API_KEY: "x",
        ANTHROPIC_AUTH_TOKEN: "x",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8317",
        CLAUDE_CODE_OAUTH_TOKEN: "x",
        CLAUDE_CONFIG_DIR: "/tmp/config",
        HOME: "/home/eval",
        npm_config__authToken: "x",
        PATH: "/usr/bin",
      })
    ).toEqual({
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8317",
      CLAUDE_CONFIG_DIR: "/tmp/config",
      HOME: "/home/eval",
      PATH: "/usr/bin",
    });
  });

  it("runs Claude Code bare on Opus 5.5 with only the hub settings", () => {
    const args = hubClaudeArgs(input, "/tmp/config");
    expect(HUB_CLAUDE_MODEL).toBe("claude-opus-5-5");
    expect(args.slice(0, 2)).toEqual(["-p", input.prompt]);
    for (const flag of [
      ["--output-format", "stream-json"],
      ["--permission-mode", "bypassPermissions"],
      ["--settings", "/tmp/config/settings.json"],
      ["--model", HUB_CLAUDE_MODEL],
      ["--max-budget-usd", "2"],
    ]) {
      const index = args.indexOf(flag[0] ?? "");
      expect(args.slice(index, index + 2)).toEqual(flag);
    }
    expect(args).toEqual(
      expect.arrayContaining([
        "--verbose",
        "--no-session-persistence",
        "--bare",
      ])
    );
  });
});
