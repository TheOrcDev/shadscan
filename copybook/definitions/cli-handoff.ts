import { definePrompt } from "@copybook/core";
import { renderAgentPrompt } from "../../packages/cli/src/render-agent-prompt";
import {
  createPassingFinding,
  createPromptReport,
  pinEngineVersion,
} from "../../packages/cli/test/fixtures/prompt-report";

// Snapshots of the agent handoff the published CLI prints for --prompt,
// --apply, the post-scan menu, and GitHub Action issues. The text comes from
// renderAgentPrompt itself; this file only gives it a fixed report so the
// rendered handoff is a reviewed snapshot. Never imported by product code,
// and the CLI does not depend on Copybook. See PLAN-copybook.md, slice 3.
//
// The fixture pins the engine version (FIXTURE_ENGINE_VERSION), so a release
// does not rewrite these snapshots. Change the handoff text in
// packages/cli/src/render-agent-prompt.ts, bump AGENT_PROMPT_VERSION when the
// contract changes, and run `pnpm copybook:snapshot`.

const handoff = definePrompt({
  id: "shadscan.cli.handoff",
  title: "Agent handoff for a failing scan",
  description:
    "renderAgentPrompt output for a fixture report with one failing accessibility rule.",
  placements: ["cli/handoff"],
  template: (t) =>
    t`${renderAgentPrompt(pinEngineVersion(createPromptReport()))}`,
});

const cleanHandoff = definePrompt({
  id: "shadscan.cli.handoff.clean",
  title: "Agent handoff for a clean scan",
  description:
    "renderAgentPrompt output for the same fixture report with every rule passing (no work items).",
  placements: ["cli/handoff"],
  template: (t) =>
    t`${renderAgentPrompt(
      pinEngineVersion(createPromptReport([createPassingFinding()]))
    )}`,
});

export { cleanHandoff, handoff };
