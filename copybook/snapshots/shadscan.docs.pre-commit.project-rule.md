---
id: shadscan.docs.pre-commit.project-rule
kind: prompt
title: "Pre-commit skill project rule"
source: lib/copybook/prompts/pre-commit.ts#preCommitProjectRule
placements:
  - site/docs
params: {}
embeds: []
hash: sha256:f3ba61b90b55323c
---

## Shadscan

Before creating any commit, use $shadscan-pre-commit. Establish the current score when work begins, run Shadscan immediately before each commit, and do not commit if the score is unassessed or below the task floor.
