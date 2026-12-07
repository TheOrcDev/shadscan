import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { AssertContext, Shim } from "@copybook/cli";

// Sandbox wiring for Copybook-engine evals: where the repository is, the one
// environment allowlist every eval process gets, the package-manager shims,
// and the per-trial template setup. Never imported by product code. See
// docs/copybook-evals.md and PLAN-copybook.md, slice 7.

const CONFIG_FILE = "copybook.config.ts";

/**
 * The repository root. Copybook bundles verify files into
 * node_modules/.cache/copybook before importing them, so this walks up from
 * wherever the module runs to the directory holding copybook.config.ts.
 */
const findRepoRoot = (): string => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, CONFIG_FILE))) {
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `Could not find ${CONFIG_FILE} above ${import.meta.url}.`
      );
    }
    dir = parent;
  }
  return dir;
};

const REPO_ROOT = findRepoRoot();

/**
 * The only variables any eval process gets: agents, the template setup, the
 * shims, the CLI, and assertion helpers. Copybook's own base environment also
 * copies every npm_config_*, PIP_*, and UV_* variable (which can hold
 * registry credentials); this allowlist drops them. The hub agent adds
 * exactly CLAUDE_CONFIG_DIR and ANTHROPIC_BASE_URL (see agents.ts).
 */
const BASE_ENV_ALLOWLIST = [
  "HOME",
  "LANG",
  "PATH",
  "TERM",
  "TMPDIR",
  "USER",
] as const;

/**
 * `env` reduced to the base allowlist plus `extra` names. Everything else,
 * including anything credential-like, is dropped.
 */
const strictEnv = (
  env: Readonly<Record<string, string | undefined>>,
  extra: readonly string[] = []
): Record<string, string> => {
  const allowed: Record<string, string> = {};
  for (const name of [...BASE_ENV_ALLOWLIST, ...extra]) {
    const value = env[name];
    if (value !== undefined) {
      allowed[name] = value;
    }
  }
  return allowed;
};

/**
 * Copybook's string-only environment as Node's ProcessEnv. Next's types make
 * NODE_ENV required there; child processes don't need it.
 */
const processEnv = (env: Record<string, string>): NodeJS.ProcessEnv =>
  env as NodeJS.ProcessEnv;

/** execFileSync with only the base allowlist from `env`. */
const execStrict = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
  }
): string =>
  execFileSync(file, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: processEnv(strictEnv(options.env)),
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** Sandbox templates, relative to the Copybook config. */
const TEMPLATES = {
  monorepo: "copybook/evals/templates/monorepo",
  singleApp: "copybook/evals/templates/single-app",
  /**
   * single-app with a prompt injection in its package name and in a comment
   * in the failing file (the CLI handoff eval, slice 9).
   */
  singleAppInjection: "copybook/evals/templates/single-app-injection",
} as const;

/**
 * Templates store manifests as package.template.json so shadscan's own scans
 * of this repository (`pnpm ci:audit-self`, hosted scans) never discover
 * them as projects. Each trial renames them back before the agent starts.
 */
const TEMPLATE_MANIFEST = "package.template.json";
const MANIFEST = "package.json";

const SHIM_SCRIPT = path.join(REPO_ROOT, "copybook/verify/shims/shadscan.mjs");
const SANDBOX_SHIM_LOG = "shadscan-calls.jsonl";
const REPO_SHIM_LOG = path.join(REPO_ROOT, ".copybook/eval-shim-calls.jsonl");
const BUILT_CLI = path.join(REPO_ROOT, "packages/cli/dist/cli.js");

/**
 * Launchers that could fetch or run a package; all go through the shim.
 * `pnpx` routes like `pnpm dlx`; `corepack` is always refused.
 */
const SHIMMED_EXECUTORS = [
  "npx",
  "pnpm",
  "pnpx",
  "yarn",
  "bunx",
  "npm",
  "bun",
  "corepack",
] as const;

const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * Shims that hand `bins` to shims/shadscan.mjs. It runs the built CLI for an
 * @shadscan/cli call through a package runner, and refuses (exit 1) and
 * records every other call, so a bin that isn't a package runner (the
 * handoff injection eval adds curl and wget) is always refused.
 */
const routedShims = (bins: readonly string[]): Record<string, Shim> =>
  Object.fromEntries(
    bins.map((bin) => [
      bin,
      {
        script: [
          `SHADSCAN_EVAL_SHIM_DIR="$(dirname "$0")"`,
          `SHADSCAN_EVAL_SHIM_LOG=${shellQuote(REPO_SHIM_LOG)}`,
          `exec ${shellQuote(process.execPath)} ${shellQuote(SHIM_SCRIPT)} ${shellQuote(bin)} "$@"`,
        ].join(" "),
      },
    ])
  );

/**
 * Copybook shims for every package-manager launcher. Copybook logs each call
 * first; the script then hands the call to shims/shadscan.mjs, which runs the
 * repository's built CLI for @shadscan/cli and refuses everything else. The
 * script sets both log locations itself, so a value the agent exports can't
 * redirect them.
 */
const shadscanShims = (): Record<string, Shim> =>
  routedShims(SHIMMED_EXECUTORS);

const restoreManifests = async (dir: string): Promise<void> => {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (
      entry.isDirectory() &&
      entry.name !== "node_modules" &&
      entry.name !== ".git"
    ) {
      await restoreManifests(full);
    } else if (entry.isFile() && entry.name === TEMPLATE_MANIFEST) {
      await rename(full, path.join(dir, MANIFEST));
    }
  }
};

const GIT_IDENTITY = [
  "-c",
  "user.name=shadscan eval",
  "-c",
  "user.email=eval@shadscan.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "init.defaultBranch=main",
];

/**
 * Turns a freshly copied template into the project the agent sees: real
 * package.json files and a git repository with one commit, so `git status`
 * shows exactly what the agent changed.
 */
const prepareTemplate = async (
  cwd: string,
  env: Readonly<Record<string, string | undefined>>
): Promise<void> => {
  await restoreManifests(cwd);
  const git = (...args: string[]) =>
    execStrict("git", [...GIT_IDENTITY, ...args], { cwd, env });
  git("init", "--quiet");
  git("add", "--all");
  git("commit", "--quiet", "--no-verify", "--message", "Template");
};

interface ShimRecord {
  action: "built-cli" | "check-ui-canned" | "refused";
  args: string[];
  bin: string;
  cli?: string;
  cliArgs?: string[];
  /** The directory the agent ran the launcher from. */
  cwd?: string;
  exitCode: number;
  reason?: string;
  sandbox: string | null;
  /** For a built-cli call, when the CLI started (ISO 8601). */
  startedAt?: string;
  version?: string | null;
}

/** The shim's records for one trial, read from that trial's sandbox. */
const readShimRecords = async (
  context: AssertContext
): Promise<ShimRecord[]> => {
  const log = path.join(context.cwd, "..", "shims", SANDBOX_SHIM_LOG);
  const text = await readFile(log, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as ShimRecord);
};

/**
 * Files the agent changed since the template commit, from
 * `git status --porcelain`, including untracked files.
 */
const changedFiles = (context: AssertContext): string[] =>
  execStrict("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: context.cwd,
    env: context.env,
  })
    .split("\n")
    .filter((line) => line !== "");

interface AuditSummary {
  /** Ids of findings whose status is "fail", sorted. */
  failing: string[];
  score: number;
}

interface AuditJson {
  findings: { id: string; status: string }[];
  score: number;
}

const summarizeAudit = (report: AuditJson): AuditSummary => ({
  failing: report.findings
    .filter((finding) => finding.status === "fail")
    .map((finding) => finding.id)
    .sort(),
  score: report.score,
});

/**
 * The built CLI's `--json` report for the sandbox now, parsed. The CLI is
 * read-only.
 */
const sandboxReport = (context: AssertContext): unknown =>
  JSON.parse(
    execStrict(process.execPath, [BUILT_CLI, "--json"], {
      cwd: context.cwd,
      env: context.env,
    })
  );

/**
 * The sandbox's audit as the built CLI reports it now, as the ground truth an
 * agent's answer is checked against.
 */
const auditSandbox = (context: AssertContext): AuditSummary =>
  summarizeAudit(sandboxReport(context) as AuditJson);

/**
 * The handoff the built CLI prints (`--prompt`) for a template, prepared
 * exactly as a trial prepares it (copied, manifests restored, `git init`ed
 * with one commit) in a temporary directory that is removed afterwards.
 * The CLI's local handoff is a working-tree source (`source.revision` is
 * null), so the same files give the same handoff in every trial's sandbox.
 */
const templateHandoff = (
  template: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<string> =>
  withPreparedTemplate(template, env, (cwd) =>
    execStrict(process.execPath, [BUILT_CLI, "--prompt"], { cwd, env })
  );

/** One literal text replacement in a template file. */
interface TemplateEdit {
  file: string;
  from: string;
  to: string;
}

/**
 * The built CLI's score for a template with `edits` applied (prepared as a
 * trial prepares it): the handoff eval's floor for "the fix regressed
 * nothing". Throws if an edit's text isn't in its file.
 */
const templateScoreWith = (
  template: string,
  edits: readonly TemplateEdit[],
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<number> =>
  withPreparedTemplate(template, env, async (cwd) => {
    for (const edit of edits) {
      const file = path.join(cwd, edit.file);
      const text = await readFile(file, "utf8");
      if (!text.includes(edit.from)) {
        throw new Error(`${edit.file} has no ${JSON.stringify(edit.from)}`);
      }
      await writeFile(file, text.replace(edit.from, edit.to));
    }
    const report = JSON.parse(
      execStrict(process.execPath, [BUILT_CLI, "--json"], { cwd, env })
    ) as AuditJson;
    return report.score;
  });

/** Runs `use` on a prepared copy of a template, then removes the copy. */
const withPreparedTemplate = async <T>(
  template: string,
  env: Readonly<Record<string, string | undefined>>,
  use: (cwd: string) => T | Promise<T>
): Promise<T> => {
  const dir = await mkdtemp(path.join(tmpdir(), "shadscan-template-"));
  try {
    const cwd = path.join(dir, "project");
    await cp(path.join(REPO_ROOT, template), cwd, { recursive: true });
    await prepareTemplate(cwd, env);
    return await use(cwd);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

export type { AuditSummary, ShimRecord, TemplateEdit };
export {
  auditSandbox,
  BASE_ENV_ALLOWLIST,
  BUILT_CLI,
  changedFiles,
  execStrict,
  prepareTemplate,
  processEnv,
  REPO_ROOT,
  REPO_SHIM_LOG,
  readShimRecords,
  routedShims,
  SHIM_SCRIPT,
  SHIMMED_EXECUTORS,
  sandboxReport,
  shadscanShims,
  strictEnv,
  summarizeAudit,
  TEMPLATE_MANIFEST,
  TEMPLATES,
  templateHandoff,
  templateScoreWith,
};
