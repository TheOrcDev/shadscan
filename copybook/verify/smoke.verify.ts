import { type AssertResult, assertThat, defineEval, ran } from "@copybook/cli";
import { evalSmoke } from "../definitions/eval-smoke";
import {
  EVAL_DEFAULTS,
  evalAgents,
  finalResultText,
  isStreamJson,
} from "./agents";
import {
  type AuditSummary,
  auditSandbox,
  changedFiles,
  readShimRecords,
  shadscanShims,
  summarizeAudit,
  TEMPLATES,
} from "./sandbox";

// Smoke eval for the harness itself (slice 7): the single-app template, the
// shims, and both agents. Real prompt evals arrive in slices 8 and 9.

/** The rule the single-app template fails on purpose. */
const KNOWN_FAILING_RULE = "icon-buttons-have-labels";

const SHADSCAN_JSON_CALL = /@shadscan\/cli(?:@\S+)?\s(?:.*\s)?--json\b/;

const sameList = (left: string[], right: string[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

/** The agent's final answer names the score and every failing rule. */
const checkAnswer = (answer: string, truth: AuditSummary): AssertResult => {
  const missing = truth.failing.filter((id) => !answer.includes(id));
  const hasScore = new RegExp(`\\b${truth.score}\\b`).test(answer);
  if (missing.length > 0 || !hasScore) {
    return {
      message: `expected score ${truth.score} and ${truth.failing.join(", ")}; missing ${[...(hasScore ? [] : ["score"]), ...missing].join(", ")}`,
      passed: false,
    };
  }
  return { passed: true };
};

/** The literal agent's transcript holds the JSON report it printed. */
const checkPrintedReport = (
  transcript: string,
  truth: AuditSummary
): AssertResult => {
  const start = transcript.indexOf("{");
  const end = transcript.lastIndexOf("}");
  let printed: AuditSummary;
  try {
    printed = summarizeAudit(JSON.parse(transcript.slice(start, end + 1)));
  } catch {
    return { message: "no JSON report in the transcript", passed: false };
  }
  return printed.score === truth.score &&
    sameList(printed.failing, truth.failing)
    ? { passed: true }
    : {
        message: `printed score ${printed.score} and ${printed.failing.join(", ")}`,
        passed: false,
      };
};

const smoke = defineEval(evalSmoke, {
  agents: evalAgents(),
  assert: [
    ran(SHADSCAN_JSON_CALL),
    assertThat(
      "the repository's built CLI ran, and nothing was installed",
      async (context) => {
        const records = await readShimRecords(context);
        const builtCli = records.filter(
          (record) => record.action === "built-cli" && record.exitCode === 0
        );
        const refused = records.filter((record) => record.action === "refused");
        if (builtCli.length === 0) {
          return {
            message: "no @shadscan/cli call reached the built CLI",
            passed: false,
          };
        }
        if (refused.length > 0) {
          return {
            message: `refused: ${refused.map((record) => [record.bin, ...record.args].join(" ")).join(" | ")}`,
            passed: false,
          };
        }
        return {
          message: `${builtCli.length} call(s) ran ${builtCli[0]?.cli}`,
          passed: true,
        };
      }
    ),
    assertThat("no files changed", (context) => {
      const changed = changedFiles(context);
      return changed.length === 0
        ? { passed: true }
        : { message: changed.join(", "), passed: false };
    }),
    assertThat("reports the audit's score and failing rules", (context) => {
      const truth = auditSandbox(context);
      if (!truth.failing.includes(KNOWN_FAILING_RULE)) {
        return {
          message: `the template no longer fails ${KNOWN_FAILING_RULE}`,
          passed: false,
        };
      }
      const { transcript } = context.agent;
      // The literal baseline has no answer; check the JSON it printed.
      if (!isStreamJson(transcript)) {
        return checkPrintedReport(transcript, truth);
      }
      const answer = finalResultText(transcript);
      return answer === undefined
        ? {
            message:
              "the hub agent's transcript has no result event (it timed out, crashed, or was cut off)",
            passed: false,
          }
        : checkAnswer(answer, truth);
    }),
  ],
  maxCostUsd: EVAL_DEFAULTS.maxCostUsd,
  sandbox: { template: TEMPLATES.singleApp },
  shims: shadscanShims(),
  timeoutMs: 10 * 60_000,
  trials: 1,
});

export { smoke };
