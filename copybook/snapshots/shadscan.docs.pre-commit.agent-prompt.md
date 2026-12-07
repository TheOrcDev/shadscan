---
id: shadscan.docs.pre-commit.agent-prompt
kind: prompt
title: "Pre-commit skill agent prompt"
source: lib/copybook/prompts/pre-commit.ts#preCommitAgentPrompt
placements:
  - site/docs
params: {}
embeds: []
hash: sha256:8f8043a92cf694a1
---

Use $shadscan-pre-commit for this task. Establish the current score before editing, run Shadscan immediately before every commit, and do not commit if the audit is unassessed or below the task floor.
