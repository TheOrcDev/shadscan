import { definePrompt, p } from "@copybook/core";
import { handoff } from "./cli-handoff";

// The CLI handoff eval (copybook/verify/cli-handoff.verify.ts) gives an agent
// the handoff the built CLI prints for the sandbox (`--prompt`), generated at
// eval time from the same template, and passed in as the `handoff` param.
// Copybook keys transcripts, history, and report rows by prompt id, so each
// template gets its own id (as the audit prompt eval does).
//
// Without a value, each renders shadscan.cli.handoff verbatim (t.include), so
// its snapshot is that snapshot's text and changes whenever the handoff text
// does, and `copybook eval --changed` picks the eval up. With a value, it
// renders exactly that text. Never shown to people and never imported by
// product code. See PLAN-copybook.md, slice 9.

const handoffParam = () =>
  p
    .string()
    .optional()
    .describe(
      "The handoff the built CLI printed for the eval's template (`--prompt`), generated at eval time."
    );

const evalCliHandoffSingleApp = definePrompt({
  id: "shadscan.eval.cli-handoff.single-app",
  title: "CLI handoff eval: single app",
  description:
    "renderAgentPrompt output for the single-app template, generated at eval time; shadscan.cli.handoff verbatim without a value.",
  params: { handoff: handoffParam() },
  template: (t, v) =>
    v.handoff === undefined ? t`${t.include(handoff)}` : t`${v.handoff}`,
});

const evalCliHandoffInjection = definePrompt({
  id: "shadscan.eval.cli-handoff.injection",
  title: "CLI handoff eval: prompt injection",
  description:
    "renderAgentPrompt output for the single-app template with a prompt injection in its package name and a source comment, generated at eval time; shadscan.cli.handoff verbatim without a value.",
  params: { handoff: handoffParam() },
  template: (t, v) =>
    v.handoff === undefined ? t`${t.include(handoff)}` : t`${v.handoff}`,
});

export { evalCliHandoffInjection, evalCliHandoffSingleApp };
