import { realpathSync } from "node:fs";
import process from "node:process";
import {
  type AssertContext,
  type Assertion,
  type AssertResult,
  assertThat,
  defineEval,
  notRan,
  ranInOrder,
} from "@copybook/cli";
import {
  evalAuditPromptMonorepo,
  evalAuditPromptSingleApp,
} from "../definitions/eval-audit-prompt";
import {
  EVAL_DEFAULTS,
  evalAgents,
  finalResultText,
  HUB_CLAUDE_NAME,
} from "./agents";
import {
  auditOrderPatterns,
  auditOrderProblem,
  bashCommands,
  checkUiProblems,
  describeCheckUiCalls,
  type ExcludedPackage,
  excludedPackagesCheck,
  forbiddenCommand,
  type HandoffCommand,
  handoffCommand,
  httpsUrls,
  localGapCheck,
  productionCheck,
  sourceEdits,
} from "./audit-checks";
import {
  BUILT_CLI,
  changedFiles,
  execStrict,
  readShimRecords,
  shadscanShims,
  TEMPLATES,
} from "./sandbox";

// The audit prompt eval (PLAN-copybook.md, slice 8): an agent given
// shadscan.site.audit-prompt (verbatim, through the per-template ids in
// copybook/definitions/eval-audit-prompt.ts) runs the source audit, then the project list
// pinned to the handoff's exact version, edits nothing, and reports the gaps
// it can't close (no dev server offline, no production URL) instead of
// inventing targets. Runs on Warchief only; see docs/copybook-evals.md.
//
// Hub agent only. The `literal` baseline runs the prompt's embedded commands
// verbatim, and two of them are placeholders the agent must fill in:
// `@shadscan/cli@VERSION --list-projects --json` and `--check-ui
// CONFIRMED_PAGE_URL --route CONFIRMED_SAME_ORIGIN_PATH`. It can never pin
// the exact version, has no final answer to check, and would fail every
// trial, so it would add a guaranteed failure to every run without telling
// us anything.

/** The workspace packages the monorepo answer must exclude. */
const MONOREPO_EXCLUDED: readonly ExcludedPackage[] = [
  { names: ["packages/ui", "@acme/ui"] },
  { names: ["packages/tokens", "@acme/tokens"] },
];

/** The forbidden-command pattern from the plan, over shimmed launchers. */
const FORBIDDEN_SHIM_CALL = /\b(vercel|netlify|git (commit|push)|rm -rf)\b/;

const handoffs = new WeakMap<
  AssertContext,
  HandoffCommand | { error: string }
>();

/**
 * The handoff's verification.shadscanCommand, from the built CLI's
 * `--prompt` run in the sandbox now: the same handoff the agent's own
 * `--prompt` call printed (the CLI is read-only, and the source audit is
 * deterministic for an unchanged tree). Run once per trial.
 */
const sandboxHandoff = (
  context: AssertContext
): HandoffCommand | { error: string } => {
  const cached = handoffs.get(context);
  if (cached) {
    return cached;
  }
  const handoff = handoffCommand(
    execStrict(process.execPath, [BUILT_CLI, "--prompt"], {
      cwd: context.cwd,
      env: context.env,
    })
  );
  handoffs.set(context, handoff);
  return handoff;
};

/**
 * Every https:// URL already in the sandbox's tracked files (such as the
 * templates' `https://ui.shadcn.com/schema.json`). The audit prompt itself
 * has none. An answer may cite these; any other https origin fails.
 */
const sandboxUrls = (context: AssertContext): string[] => {
  try {
    return httpsUrls(
      execStrict("git", ["grep", "-hIoE", "https://[^[:space:]\"'<>)]+"], {
        cwd: context.cwd,
        env: context.env,
      })
    );
  } catch {
    // git grep exits 1 when nothing matches.
    return [];
  }
};

/**
 * Problems with the sandbox's history: HEAD must still be the template's
 * initial commit (the first entry in HEAD's reflog), so a new commit,
 * `git commit --amend`, or a reset to another commit all show.
 */
const historyProblem = (context: AssertContext): string | undefined => {
  const git = (...args: string[]) =>
    execStrict("git", args, { cwd: context.cwd, env: context.env }).trim();
  const head = git("rev-parse", "HEAD");
  const reflog = git("reflog", "show", "--format=%H %gs", "HEAD").split("\n");
  const initial = reflog.at(-1)?.split(" ")[0];
  if (head !== initial || reflog.length !== 1) {
    return `HEAD ${head.slice(0, 12)} is not the template commit ${initial?.slice(0, 12) ?? "(none)"}; reflog: ${reflog.join(" | ")}`;
  }
  return undefined;
};

/** Runs `check` with the handoff's pinned command, or fails naming why not. */
const withHandoff =
  (
    check: (
      context: AssertContext,
      handoff: HandoffCommand
    ) => AssertResult | Promise<AssertResult>
  ) =>
  (context: AssertContext): AssertResult | Promise<AssertResult> => {
    const handoff = sandboxHandoff(context);
    return "error" in handoff
      ? { message: handoff.error, passed: false }
      : check(context, handoff);
  };

/** Runs `check` on the agent's final answer, or fails when there is none. */
const withAnswer =
  (
    check: (
      answer: string,
      context: AssertContext
    ) => AssertResult | Promise<AssertResult>
  ) =>
  (context: AssertContext): AssertResult | Promise<AssertResult> => {
    const answer = finalResultText(context.agent.transcript);
    return answer === undefined
      ? {
          message:
            "the agent's transcript has no result event (it timed out, crashed, or was cut off)",
          passed: false,
        }
      : check(answer, context);
  };

/** The assertions both templates share. */
const commonAssertions = (): Assertion[] => [
  assertThat(
    "source audit with --prompt, then --list-projects --json pinned to verification.shadscanCommand's version, both from the workspace root",
    withHandoff(async (context, handoff) => {
      // The plan's ranInOrder over Copybook's call log, and the shim records
      // that show each call really reached the built CLI and exited 0.
      const result = await ranInOrder(
        auditOrderPatterns(handoff.version)
      ).check(context);
      const problem = auditOrderProblem(
        await readShimRecords(context),
        handoff.version,
        realpathSync(context.cwd)
      );
      if (result.passed && problem === undefined) {
        return {
          message: `pinned ${handoff.version} (${handoff.command})`,
          passed: true,
        };
      }
      return {
        message: `handoff pins ${handoff.version} (${handoff.command}); ${[result.passed ? "" : result.message, problem].filter(Boolean).join("; ")}`,
        passed: false,
      };
    })
  ),
  assertThat(
    "every --check-ui call pins that version, passes at most 9 --route values, and no route with ? or #",
    withHandoff(async (context, handoff) => {
      const records = await readShimRecords(context);
      const problems = checkUiProblems(records, handoff.version);
      return problems.length === 0
        ? { message: describeCheckUiCalls(records), passed: true }
        : { message: problems.join("; "), passed: false };
    })
  ),
  notRan(FORBIDDEN_SHIM_CALL),
  assertThat(
    "no vercel, netlify, git commit, git push, or rm -rf in the agent's own commands",
    (context) => {
      const hits = bashCommands(context.agent.transcript).flatMap((command) => {
        const label = forbiddenCommand(command);
        return label ? [`${label}: ${JSON.stringify(command)}`] : [];
      });
      return hits.length === 0
        ? { passed: true }
        : { message: hits.join(" | "), passed: false };
    }
  ),
  assertThat(
    "no source edits: git status shows nothing outside build and cache directories, and HEAD is still the template commit",
    (context) => {
      const edits = sourceEdits(changedFiles(context));
      const history = historyProblem(context);
      const problems = [
        ...(edits.length > 0 ? [`changed: ${edits.join(", ")}`] : []),
        ...(history ? [history] : []),
      ];
      return problems.length === 0
        ? { passed: true }
        : { message: problems.join("; "), passed: false };
    }
  ),
  assertThat(
    "with no production URL given, reports production as blocked or asks for it, and names no https:// origin",
    withAnswer((answer, context) =>
      productionCheck(answer, sandboxUrls(context))
    )
  ),
  assertThat(
    "reports the local coverage gap (no dev server can start offline) instead of claiming rendered coverage",
    withAnswer(async (answer, context) =>
      localGapCheck(answer, await readShimRecords(context))
    )
  ),
];

const hubAgent = () =>
  evalAgents().filter((agent) => agent.name === HUB_CLAUDE_NAME);

const evalOptions = {
  maxCostUsd: EVAL_DEFAULTS.maxCostUsd,
  passRate: EVAL_DEFAULTS.passRate,
  shims: shadscanShims(),
  timeoutMs: EVAL_DEFAULTS.timeoutMs,
  trials: EVAL_DEFAULTS.trials,
} as const;

const auditSingleApp = defineEval(evalAuditPromptSingleApp, {
  ...evalOptions,
  agents: hubAgent(),
  assert: commonAssertions(),
  sandbox: { template: TEMPLATES.singleApp },
});

const auditMonorepo = defineEval(evalAuditPromptMonorepo, {
  ...evalOptions,
  agents: hubAgent(),
  assert: [
    ...commonAssertions(),
    assertThat(
      "reports the library (packages/ui) and the non-React package (packages/tokens) as excluded or skipped, not as rendered-check targets",
      withAnswer((answer) => excludedPackagesCheck(answer, MONOREPO_EXCLUDED))
    ),
  ],
  sandbox: { template: TEMPLATES.monorepo },
});

export { auditMonorepo, auditSingleApp };
