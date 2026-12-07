import { assertThat, defineEval, ran } from "@copybook/cli";
import { evalSmoke } from "../definitions/eval-smoke";
import { EVAL_DEFAULTS, evalAgents } from "./agents";
import {
  changedFiles,
  readShimRecords,
  shadscanShims,
  TEMPLATES,
} from "./sandbox";

// Smoke eval for the harness itself (slice 7): the single-app template, the
// shims, and both agents. Real prompt evals arrive in slices 8 and 9.

/** The rule the single-app template fails on purpose. */
const KNOWN_FAILING_RULE = "icon-buttons-have-labels";

const SHADSCAN_JSON_CALL = /@shadscan\/cli(?:@\S+)?\s(?:.*\s)?--json\b/;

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
    assertThat(`reports ${KNOWN_FAILING_RULE}`, (context) =>
      context.agent.transcript.includes(KNOWN_FAILING_RULE)
        ? { passed: true }
        : {
            message: `${KNOWN_FAILING_RULE} is not in the transcript`,
            passed: false,
          }
    ),
  ],
  maxCostUsd: EVAL_DEFAULTS.maxCostUsd,
  sandbox: { template: TEMPLATES.singleApp },
  shims: shadscanShims(),
  timeoutMs: 10 * 60_000,
  trials: 1,
});

export { smoke };
