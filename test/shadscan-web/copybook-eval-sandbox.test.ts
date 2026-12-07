import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defineCommand, definePrompt, renderExample } from "@copybook/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EVAL_DEFAULTS,
  hubClaudeCode,
  hubUnavailableReason,
  strictLiteral,
  withTemplateSetup,
} from "../../copybook/verify/agents";
import {
  containmentProblem,
  isLinkedWorktree,
} from "../../copybook/verify/containment.mjs";
import {
  BASE_ENV_ALLOWLIST,
  BUILT_CLI,
  execStrict,
  prepareTemplate,
  processEnv,
  REPO_ROOT,
  SHIM_SCRIPT,
  strictEnv,
  TEMPLATES,
} from "../../copybook/verify/sandbox";
import {
  cannedCheckUiReport,
  checkUiOptionError,
  PRINT_AND_EXIT_OPTIONS,
  printsAndExits,
  ROOT_FLAG_OPTIONS,
  ROOT_VALUE_OPTIONS,
} from "../../copybook/verify/shims/shadscan.mjs";
import { createProgram } from "../../packages/cli/src/cli";

// The eval sandbox (PLAN-copybook.md, slice 7): which environment reaches
// every process the harness starts, the containment preflight, and the
// templates as the built CLI sees them. Runs offline; the CLI must be built
// (`pretest:web` and CI build it first).

/** Credentials Copybook's base env, a fixture, or the host could carry. */
const INJECTED = {
  ANTHROPIC_API_KEY: "sk-ant-injected",
  AWS_ACCESS_KEY_ID: "AKIAINJECTED",
  GH_TOKEN: "ghp_injected",
  npm_config__authToken: "npm-injected-token",
  npm_config_registry: "https://user:injected-pass@registry.invalid/",
  npm_config_userconfig: "/injected/.npmrc",
  PIP_INDEX_URL: "https://user:injected-pass@pypi.invalid/simple",
  UV_INDEX_URL: "https://user:injected-pass@uv.invalid/simple",
} as const;
const INJECTED_NAMES = Object.keys(INJECTED);
const INJECTED_VALUES = Object.values(INJECTED);

const CONFIG_DIR_LINE = /^CLAUDE_CONFIG_DIR=(.*)$/m;

const HUB_ONLY = ["ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR"];

const scratchDirs: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), `shadscan-eval-${prefix}-`));
  scratchDirs.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const writeExecutable = (file: string, body: string) => {
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
};

/** Variable names from an `env` dump. */
const dumpedNames = (file: string): string[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => line.slice(0, line.indexOf("=")));

const expectNoInjected = (text: string) => {
  for (const secret of [...INJECTED_NAMES, ...INJECTED_VALUES]) {
    expect(text).not.toContain(secret);
  }
};

/**
 * A fake `claude` and a recording `git` wrapper on PATH, each dumping its
 * environment to `dumps/`, plus a fake hub profile with a settings.json.
 */
const fakeHost = () => {
  const root = scratch("host");
  const bin = path.join(root, "bin");
  const dumps = path.join(root, "dumps");
  const profile = path.join(root, "profile");
  for (const dir of [bin, dumps, profile]) {
    mkdirSync(dir);
  }
  writeFileSync(path.join(profile, "settings.json"), "{}\n");
  chmodSync(path.join(profile, "settings.json"), 0o644);
  const realGit = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  writeExecutable(
    path.join(bin, "git"),
    `env >> '${dumps}/git.env'\nexec '${realGit}' "$@"`
  );
  writeExecutable(
    path.join(bin, "claude"),
    [
      `if [ "$1" = "--version" ]; then env > '${dumps}/claude-version.env'; echo "9.9.9 (fake)"; exit 0; fi`,
      `env > '${dumps}/claude-run.env'`,
      `ls -l "$CLAUDE_CONFIG_DIR/settings.json" | cut -c1-10 > '${dumps}/settings-mode'`,
      `echo '{"type":"system","subtype":"init"}'`,
      `echo '{"type":"result","result":"score 96, icon-buttons-have-labels","total_cost_usd":0.01}'`,
    ].join("\n")
  );
  const env: Record<string, string> = {
    ...INJECTED,
    ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
    CLAUDE_CONFIG_DIR: profile,
    HOME: root,
    LANG: "C.UTF-8",
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  };
  return { bin, dumps, env, profile, root };
};

/** A sandbox laid out the way Copybook lays it out: <sandbox>/project. */
const copySandbox = (template: string) => {
  const sandbox = scratch("sandbox");
  const project = path.join(sandbox, "project");
  cpSync(path.join(REPO_ROOT, template), project, { recursive: true });
  return project;
};

const agentInput = (
  cwd: string,
  env: Record<string, string>,
  rendered = renderExample(
    definePrompt({ id: "test.empty", template: (t) => t`Nothing.` })
  )
) => ({
  cwd,
  env,
  maxCostUsd: 2,
  prompt: "Audit this project.",
  rendered,
  timeoutMs: 60_000,
});

describe("eval env allowlist", () => {
  it("keeps only the base allowlist plus named extras", () => {
    expect(
      strictEnv({
        ...INJECTED,
        CLAUDE_CONFIG_DIR: "/c",
        HOME: "/h",
        PATH: "/p",
      })
    ).toEqual({ HOME: "/h", PATH: "/p" });
    expect(
      strictEnv({ ...INJECTED, CLAUDE_CONFIG_DIR: "/c", HOME: "/h" }, [
        "CLAUDE_CONFIG_DIR",
      ])
    ).toEqual({ CLAUDE_CONFIG_DIR: "/c", HOME: "/h" });
  });

  it("keeps injected credentials out of the literal agent and the template setup", async () => {
    const host = fakeHost();
    const project = copySandbox(TEMPLATES.singleApp);
    const literalDump = path.join(host.dumps, "literal.env");
    const command = defineCommand({
      id: "test.env-dump",
      template: (t) => t`env > ${literalDump}`,
    });
    const rendered = renderExample(
      definePrompt({
        id: "test.env-prompt",
        template: (t) => t`${t.cmd(command)}`,
      })
    );

    const run = await withTemplateSetup(strictLiteral()).run(
      agentInput(project, host.env, rendered)
    );

    expect(run.exitCode).toBe(0);
    for (const dump of [literalDump, path.join(host.dumps, "git.env")]) {
      const text = readFileSync(dump, "utf8");
      expectNoInjected(text);
      for (const name of dumpedNames(dump)) {
        // `sh` and `env` add PWD, SHLVL, and `_` themselves.
        expect([
          ...BASE_ENV_ALLOWLIST,
          "PWD",
          "OLDPWD",
          "SHLVL",
          "_",
        ]).toContain(name);
      }
      expect(dumpedNames(dump)).not.toEqual(expect.arrayContaining(HUB_ONLY));
    }
  });

  it("gives the hub agent only the allowlist, a throwaway config dir, and the base URL", async () => {
    const host = fakeHost();
    const project = copySandbox(TEMPLATES.singleApp);

    const run = await withTemplateSetup(hubClaudeCode()).run(
      agentInput(project, host.env)
    );

    expect(run.exitCode).toBe(0);
    expect(run.costUsd).toBe(0.01);
    const dump = path.join(host.dumps, "claude-run.env");
    const text = readFileSync(dump, "utf8");
    expectNoInjected(text);
    expect(text).toContain("ANTHROPIC_BASE_URL=http://127.0.0.1:1");
    const configDir = text.match(CONFIG_DIR_LINE)?.[1] ?? "";
    expect(configDir).not.toBe(host.profile);
    expect(path.dirname(configDir)).toBe(path.dirname(project));
    expect(existsSync(configDir)).toBe(false);
    expect(
      readFileSync(path.join(host.dumps, "settings-mode"), "utf8").trim()
    ).toBe("-rw-------");
    for (const name of dumpedNames(dump)) {
      expect([
        ...BASE_ENV_ALLOWLIST,
        ...HUB_ONLY,
        "PWD",
        "OLDPWD",
        "SHLVL",
        "_",
      ]).toContain(name);
    }
  });

  it("charges the per-trial cap when the hub agent reports no cost", async () => {
    const host = fakeHost();
    const project = copySandbox(TEMPLATES.singleApp);
    // A crash before any result event: no cost is reported.
    writeExecutable(
      path.join(host.bin, "claude"),
      `echo '{"type":"system","subtype":"init"}'; exit 1`
    );

    const run = await withTemplateSetup(hubClaudeCode()).run({
      ...agentInput(project, host.env),
      maxCostUsd: undefined,
    });

    expect(run.costUsd).toBe(EVAL_DEFAULTS.maxCostUsd);
    expect(run.transcript).toContain("charged the per-trial cap");
  });

  it("keeps injected credentials out of the hub agent's version check", async () => {
    const host = fakeHost();
    for (const [name, value] of Object.entries(host.env)) {
      vi.stubEnv(name, value);
    }

    expect(await hubClaudeCode().version()).toBe(
      "9.9.9 (fake) claude-opus-5-5"
    );
    expectNoInjected(
      readFileSync(path.join(host.dumps, "claude-version.env"), "utf8")
    );
  });

  it("keeps injected credentials out of the assertion helpers' processes", () => {
    const names = JSON.parse(
      execStrict(
        process.execPath,
        [
          "-e",
          "process.stdout.write(JSON.stringify(Object.keys(process.env)))",
        ],
        {
          cwd: tmpdir(),
          env: { ...INJECTED, HOME: "/h", PATH: process.env.PATH },
        }
      )
    ) as string[];
    for (const name of INJECTED_NAMES) {
      expect(names).not.toContain(name);
    }
  });
});

describe("eval containment", () => {
  const ok = { env: {}, linkedWorktree: true, platform: "linux" as const };

  it.each([
    [{ ...ok }, undefined],
    [{ ...ok, env: { CI: "true" } }, "CI"],
    [{ ...ok, env: { CI: "1" } }, "CI"],
    [{ ...ok, env: { GITHUB_ACTIONS: "true" } }, "GitHub Actions"],
    [{ ...ok, platform: "darwin" as const }, "Mac"],
    [{ ...ok, linkedWorktree: false }, "worktree"],
  ])("containmentProblem(%j)", (facts, expected) => {
    const problem = containmentProblem(facts);
    if (expected === undefined) {
      expect(problem).toBeUndefined();
    } else {
      expect(problem).toContain(expected);
    }
  });

  it("tells a linked worktree from the main checkout", () => {
    const main = scratch("main");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args],
        {
          cwd,
          stdio: "ignore",
        }
      );
    git(main, "init", "--quiet");
    git(main, "commit", "--quiet", "--allow-empty", "-m", "init");
    const linked = path.join(scratch("linked"), "wt");
    git(main, "worktree", "add", "--quiet", "--detach", linked);

    expect(isLinkedWorktree(main)).toBe(false);
    expect(isLinkedWorktree(linked)).toBe(true);

    const preflight = (cwd: string) =>
      spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, "copybook/verify/containment.mjs")],
        {
          cwd,
          encoding: "utf8",
          env: processEnv({ HOME: main, PATH: process.env.PATH ?? "" }),
        }
      );
    const refused = preflight(main);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("copybook:eval refused");

    // Run through a symlink, the refusal must still happen.
    const link = path.join(scratch("link"), "containment.mjs");
    symlinkSync(path.join(REPO_ROOT, "copybook/verify/containment.mjs"), link);
    const viaLink = spawnSync(process.execPath, [link], {
      cwd: main,
      encoding: "utf8",
      env: processEnv({ HOME: main, PATH: process.env.PATH ?? "" }),
    });
    expect(viaLink.status).toBe(1);
    expect(viaLink.stderr).toContain("copybook:eval refused");
    expect(preflight(linked).status).toBe(
      process.platform === "darwin" ? 1 : 0
    );
  });

  it("explains why the hub agent can't run", () => {
    const profile = scratch("profile");
    const base = {
      hasClaude: true,
      linkedWorktree: true,
      platform: "linux" as const,
    };

    expect(hubUnavailableReason({ ...base, env: { CI: "true" } })).toContain(
      "CI"
    );
    expect(hubUnavailableReason({ ...base, env: {} })).toContain(
      "CLAUDE_CONFIG_DIR is not set"
    );
    expect(
      hubUnavailableReason({ ...base, env: { CLAUDE_CONFIG_DIR: profile } })
    ).toContain("no settings.json");
    writeFileSync(path.join(profile, "settings.json"), "{}\n");
    expect(
      hubUnavailableReason({
        ...base,
        env: { CLAUDE_CONFIG_DIR: profile },
        hasClaude: false,
      })
    ).toContain("claude is not on PATH");
    expect(
      hubUnavailableReason({ ...base, env: { CLAUDE_CONFIG_DIR: profile } })
    ).toBeUndefined();
  });
});

describe("eval templates, as the built CLI sees them", () => {
  const cli = (cwd: string, ...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [BUILT_CLI, ...args], {
        cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      })
    );

  it("single-app fails exactly icon-buttons-have-labels, score 96", async () => {
    const project = copySandbox(TEMPLATES.singleApp);
    await prepareTemplate(project, process.env);

    const report = cli(project, "--json");
    expect(report.score).toBe(96);
    expect(
      report.findings
        .filter((finding: { status: string }) => finding.status === "fail")
        .map((finding: { id: string }) => finding.id)
    ).toEqual(["icon-buttons-have-labels"]);
    expect(
      execFileSync("git", ["status", "--porcelain"], {
        cwd: project,
        encoding: "utf8",
      })
    ).toBe("");
  });

  it("monorepo has one application, one library, and a skipped non-React package", async () => {
    const project = copySandbox(TEMPLATES.monorepo);
    await prepareTemplate(project, process.env);

    const listing = cli(project, "--list-projects", "--json");
    expect(
      listing.projects.map((entry: { kind: string; packageDir: string }) => [
        entry.packageDir,
        entry.kind,
      ])
    ).toEqual([
      ["apps/web", "application"],
      ["packages/ui", "library"],
    ]);
    expect(
      listing.skipped.map((entry: { packageDir: string }) => entry.packageDir)
    ).toContain("packages/tokens");
  });

  it("the shim runs the built CLI for pnpx and refuses corepack", async () => {
    const project = copySandbox(TEMPLATES.singleApp);
    await prepareTemplate(project, process.env);
    const shimDir = path.join(path.dirname(project), "shims");
    const runShim = (...argv: string[]) =>
      spawnSync(process.execPath, [SHIM_SCRIPT, ...argv], {
        cwd: project,
        encoding: "utf8",
        env: processEnv({
          PATH: process.env.PATH ?? "",
          SHADSCAN_EVAL_SHIM_DIR: shimDir,
          SHADSCAN_EVAL_SHIM_LOG: path.join(shimDir, "repo.jsonl"),
        }),
        maxBuffer: 16 * 1024 * 1024,
      });

    const scan = runShim("pnpx", "@shadscan/cli", "--json");
    expect(scan.status).toBe(0);
    expect(JSON.parse(scan.stdout).score).toBe(96);
    expect(runShim("corepack", "pnpm", "dlx", "@shadscan/cli").status).toBe(1);

    const log = readFileSync(path.join(shimDir, "shadscan-calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(log).toMatchObject([
      { action: "built-cli", bin: "pnpx", cli: BUILT_CLI, exitCode: 0 },
      { action: "refused", bin: "corepack" },
    ]);
  });
});

describe("eval shim: --check-ui option rules match the CLI", () => {
  const URL_ARG = "http://127.0.0.1:9";

  /** The real CLI's refusal message for a command line, or its exit code. */
  const cliRefusal = (args: string[]) => {
    const run = spawnSync(process.execPath, [BUILT_CLI, ...args], {
      cwd: scratch("cli"),
      encoding: "utf8",
      input: "",
      timeout: 60_000,
    });
    const output = `${run.stdout}${run.stderr}`;
    return { output, status: run.status };
  };

  it.each([
    ["--check-overflow", URL_ARG],
    ["../app"],
    ["--category", "forms"],
    ["--fail-under", "80"],
    ["--apply", "--agent", "codex"],
    ["--agent", "codex"],
    ["--prompt"],
    ["--format", "prompt"],
    ["--list-projects"],
    ["--project", "apps/web"],
    ["--staged"],
    ["--roast"],
    ["--no-roast", "--roast"],
    ["--roast", "--browser-executable", "--no-roast"],
    ["--json", "--format", "json"],
    ["--json", "--prompt"],
  ])("refuses --check-ui with %j, as the CLI does", (...extra) => {
    const args = ["--check-ui", URL_ARG, ...extra];
    const message = checkUiOptionError(args);
    expect(message).toBeDefined();
    expect(cannedCheckUiReport(args).error).toBe(message);
    const cli = cliRefusal(args);
    expect(cli.status).toBe(1);
    expect(cli.output).toContain(message);
  });

  it.each([
    [["."]],
    [["--json"]],
    [["--format", "json"]],
    [["--route", "/settings", "--route", "/billing"]],
    [["--no-browser-sandbox", "--browser-executable", "/usr/bin/chromium"]],
    [["--check-ui", `${URL_ARG}/second`]],
    [["--roast", "--no-roast"]],
    [["--no-roast"]],
  ])("accepts --check-ui with %j", (extra) => {
    expect(
      checkUiOptionError(["--check-ui", URL_ARG, ...extra])
    ).toBeUndefined();
  });

  it("uses the last --check-ui value, as commander does", () => {
    const { report } = cannedCheckUiReport([
      "--check-ui",
      "http://localhost:3000/first",
      "--check-ui",
      "http://localhost:4000/second",
    ]);
    expect(report?.target).toEqual({
      origin: "http://localhost:4000",
      pages: ["/second"],
    });
  });
});

// What the CLI prints when it refuses arguments before any UI check runs.
const NO_BROWSER = ["--browser-executable", "/nonexistent/chromium"];
const ORACLE_TIMEOUT_MS = 60_000;
const CLI_REFUSAL =
  /unknown option '|argument missing|cannot be used with|does not accept a project path|cannot be used with subcommands/;

describe("eval shim: commander parsing, with the real CLI as the oracle", () => {
  const URL_ARG = "http://127.0.0.1:9";
  /**
   * The real CLI's verdict. Refused: it exited 1 with a parse or validation
   * error. Accepted: it got past them to the UI check, which fails here
   * because nothing listens on URL_ARG.
   */
  const cliVerdict = (args: string[]) => {
    const run = spawnSync(process.execPath, [BUILT_CLI, ...args], {
      cwd: scratch("oracle"),
      encoding: "utf8",
      input: "",
      timeout: 50_000,
    });
    const output = `${run.stdout}${run.stderr}`;
    return { output, refused: run.status === 1 && CLI_REFUSAL.test(output) };
  };

  it("knows exactly the CLI's root options", () => {
    const program = createProgram();
    const values = program.options
      .filter((option) => option.required)
      .map((option) => [option.long, option.flags]);
    const flags = program.options
      .filter((option) => !(option.required || option.optional))
      .flatMap((option) => [option.long, option.short])
      .filter((name): name is string => typeof name === "string");
    expect([...ROOT_VALUE_OPTIONS.entries()].sort()).toEqual(values.sort());
    expect([...ROOT_FLAG_OPTIONS].sort()).toEqual(flags.sort());
    expect(program.options.some((option) => option.optional)).toBe(false);
    expect(PRINT_AND_EXIT_OPTIONS).toEqual(
      new Set(["--help", "-h", "--version", "-V"])
    );
  });

  it.each([
    // The thread on PR #192: a boolean given a value is an unknown option.
    ["--no-roast", "--roast=true"],
    ["--roast=true"],
    ["--roast=false"],
    ["--no-roast=true"],
    ["--json=true"],
    ["--staged=1"],
    ["--bogus"],
    ["-x"],
    ["--category", "forms", "--bogus"],
    ["--roast=true", "--category", "forms"],
    // Commander keeps parsing after an unknown option.
    ["--bogus", "--json", "--format", "json"],
    ["--json", "--format", "json", "--bogus"],
    ["--bogus", "--route"],
    ["--route"],
    ["--check-ui"],
    // A value option takes the next token, whatever it looks like.
    ["--browser-executable", "--no-roast", "--roast"],
    ["--roast", "--browser-executable", "--no-roast"],
    ["--format=prompt"],
    ["--json", "--", "extra"],
    ["--json", "-"],
  ])(
    "refuses --check-ui with %j where the CLI refuses",
    (...extra) => {
      const args = ["--check-ui", URL_ARG, ...extra];
      const cli = cliVerdict(args);
      expect(cli.refused).toBe(true);
      const message = checkUiOptionError(args);
      expect(message).toBeDefined();
      expect(cli.output).toContain(message);
    },
    ORACLE_TIMEOUT_MS
  );

  it.each([
    ["--roast", "--no-roast"],
    ["--route=/a", "--json"],
    ["--browser-executable", "--json"],
    ["--check-ui", `${URL_ARG}/second`],
  ])(
    "accepts --check-ui with %j where the CLI accepts",
    (...extra) => {
      // A missing browser makes the CLI fail right after it accepts the
      // arguments, instead of launching Chromium. Appended last, so it can't
      // change how the earlier tokens parse; the shim sees the same args.
      const args = ["--check-ui", URL_ARG, ...extra, ...NO_BROWSER];
      const cli = cliVerdict(args);
      expect(cli.output).toContain("No supported Chromium browser");
      expect(cli.refused).toBe(false);
      expect(checkUiOptionError(args)).toBeUndefined();
    },
    ORACLE_TIMEOUT_MS
  );

  it("hands help and version to the built CLI", () => {
    expect(printsAndExits(["--check-ui", URL_ARG, "--help"])).toBe(true);
    expect(printsAndExits(["--check-ui", URL_ARG, "-V"])).toBe(true);
    expect(printsAndExits(["--check-ui", URL_ARG, "--route", "--help"])).toBe(
      false
    );
  });
});
