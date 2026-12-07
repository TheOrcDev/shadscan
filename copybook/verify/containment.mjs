#!/usr/bin/env node
// Containment rules for Copybook-engine evals (decision D1): only on
// Warchief, only in a disposable git worktree, never on macOS or in CI.
// `pnpm copybook:eval` runs this file first (precopybook:eval) and stops
// before any agent runs when a rule fails; the hub adapter checks the same
// rules before it starts Claude Code. See docs/copybook-evals.md.

import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { HOME: process.env.HOME ?? "", PATH: process.env.PATH ?? "" },
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/**
 * True when `cwd` is inside a linked git worktree, not the main checkout.
 *
 * @param {string} cwd
 * @returns {boolean}
 */
const isLinkedWorktree = (cwd) => {
  try {
    const gitDir = path.resolve(cwd, git(cwd, "rev-parse", "--git-dir"));
    const commonDir = path.resolve(
      cwd,
      git(cwd, "rev-parse", "--git-common-dir")
    );
    return gitDir !== commonDir;
  } catch {
    return false;
  }
};

/**
 * Why evals must not run here, or undefined when they may. `env` and
 * `platform` default to this process's; `linkedWorktree` defaults to a git
 * check of `cwd`.
 *
 * @param {{
 *   cwd?: string;
 *   env?: Readonly<Record<string, string | undefined>>;
 *   linkedWorktree?: boolean;
 *   platform?: string;
 * }} [facts]
 * @returns {string | undefined}
 */
const containmentProblem = ({
  cwd = REPO_ROOT,
  env = process.env,
  linkedWorktree = isLinkedWorktree(cwd),
  platform = process.platform,
} = {}) => {
  if (env.GITHUB_ACTIONS === "true" || (env.CI ?? "") !== "") {
    return "evals never run in CI or GitHub Actions";
  }
  if (platform === "darwin") {
    return "evals run on Warchief, not on the Mac";
  }
  if (!linkedWorktree) {
    return "run evals from a disposable git worktree, never the main checkout";
  }
  return;
};

const isEntryPoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  const problem = containmentProblem({ cwd: process.cwd() });
  if (problem) {
    process.stderr.write(
      `copybook:eval refused: ${problem}. See docs/copybook-evals.md.\n`
    );
    process.exitCode = 1;
  }
}

export { containmentProblem, isLinkedWorktree };
