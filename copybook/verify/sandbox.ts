import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { AssertContext, Shim } from "@copybook/cli";

// Sandbox wiring for Copybook-engine evals: where the repository is, the
// package-manager shims, and the per-trial template setup. Never imported by
// product code. See docs/copybook-evals.md and PLAN-copybook.md, slice 7.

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
 * Copybook's string-only environment as Node's ProcessEnv. Next's types make
 * NODE_ENV required there; child processes don't need it.
 */
const processEnv = (env: Record<string, string>): NodeJS.ProcessEnv =>
  env as NodeJS.ProcessEnv;

/** Sandbox templates, relative to the Copybook config. */
const TEMPLATES = {
  monorepo: "copybook/evals/templates/monorepo",
  singleApp: "copybook/evals/templates/single-app",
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

/** Executors that could fetch or run a package; all go through the shim. */
const SHIMMED_EXECUTORS = [
  "npx",
  "pnpm",
  "yarn",
  "bunx",
  "npm",
  "bun",
] as const;

const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * Copybook shims for every package-manager executor. Copybook logs each call
 * first; the script then hands the call to shims/shadscan.mjs, which runs the
 * repository's built CLI for @shadscan/cli and refuses everything else.
 */
const shadscanShims = (): Record<string, Shim> =>
  Object.fromEntries(
    SHIMMED_EXECUTORS.map((bin) => [
      bin,
      {
        script: `SHADSCAN_EVAL_SHIM_DIR="$(dirname "$0")" exec ${shellQuote(process.execPath)} ${shellQuote(SHIM_SCRIPT)} ${shellQuote(bin)} "$@"`,
      },
    ])
  );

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
  env: Record<string, string>
): Promise<void> => {
  await restoreManifests(cwd);
  const git = (...args: string[]) =>
    execFileSync("git", [...GIT_IDENTITY, ...args], {
      cwd,
      env: processEnv(env),
      stdio: "ignore",
    });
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
  exitCode: number;
  reason?: string;
  sandbox: string | null;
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
  execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: context.cwd,
    encoding: "utf8",
    env: processEnv(context.env),
  })
    .split("\n")
    .filter((line) => line !== "");

const BUILT_CLI = path.join(REPO_ROOT, "packages/cli/dist/cli.js");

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
 * The sandbox's audit as the built CLI reports it now, as the ground truth an
 * agent's answer is checked against. The CLI is read-only.
 */
const auditSandbox = (context: AssertContext): AuditSummary =>
  summarizeAudit(
    JSON.parse(
      execFileSync(process.execPath, [BUILT_CLI, "--json"], {
        cwd: context.cwd,
        encoding: "utf8",
        env: processEnv(context.env),
        maxBuffer: 16 * 1024 * 1024,
      })
    ) as AuditJson
  );

export type { AuditSummary, ShimRecord };
export {
  auditSandbox,
  changedFiles,
  prepareTemplate,
  processEnv,
  REPO_ROOT,
  readShimRecords,
  SHIM_SCRIPT,
  SHIMMED_EXECUTORS,
  shadscanShims,
  summarizeAudit,
  TEMPLATE_MANIFEST,
  TEMPLATES,
};
