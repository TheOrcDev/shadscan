import { definePrompt } from "@copybook/core";
import { json } from "../../lib/copybook/cli";

// A minimal prompt that only exists to prove the eval harness end to end
// (copybook/verify/smoke.verify.ts): an agent runs one embedded @shadscan/cli
// command in the single-app template and reports what it found. Never shown
// to people and never imported by product code. See PLAN-copybook.md,
// slice 7, and docs/copybook-evals.md.

const evalSmoke = definePrompt({
  id: "shadscan.eval.smoke",
  title: "Eval harness smoke test",
  description:
    "Runs one source audit with the JSON report and reports the score and failing rules, without editing anything.",
  template: (t) => t`
    Audit this project with Shadscan. Do not edit, create, or delete files, install packages, or start servers.

    From the project root, run:

    ${t.cmd(json)}

    Then reply with the score and the id of every finding whose status is "fail".
  `,
});

export { evalSmoke };
