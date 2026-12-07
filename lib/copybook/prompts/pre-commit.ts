import { definePrompt } from "@copybook/core";

// Pre-commit skill prompt and project rule shown on /docs.
// Edit here and run `pnpm copybook:snapshot`.

const preCommitAgentPrompt = definePrompt({
  id: "shadscan.docs.pre-commit.agent-prompt",
  title: "Pre-commit skill agent prompt",
  description:
    "Task prompt that asks a coding agent to run $shadscan-pre-commit before every commit.",
  placements: ["site/docs"],
  template: (t) =>
    t`Use $shadscan-pre-commit for this task. Establish the current score before editing, run Shadscan immediately before every commit, and do not commit if the audit is unassessed or below the task floor.`,
});

const preCommitProjectRule = definePrompt({
  id: "shadscan.docs.pre-commit.project-rule",
  title: "Pre-commit skill project rule",
  description:
    "Markdown rule for AGENTS.md or CLAUDE.md that activates $shadscan-pre-commit for future commit tasks.",
  placements: ["site/docs"],
  template: (t) => t`
    ## Shadscan

    Before creating any commit, use $shadscan-pre-commit. Establish the current score when work begins, run Shadscan immediately before each commit, and do not commit if the score is unassessed or below the task floor.
  `,
});

export { preCommitAgentPrompt, preCommitProjectRule };
