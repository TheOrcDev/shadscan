---
id: shadscan.eval.smoke
kind: prompt
title: "Eval harness smoke test"
source: copybook/definitions/eval-smoke.ts#evalSmoke
placements: []
params: {}
embeds:
  - shadscan.cli.json
hash: sha256:27972cc05203bd36
---

Audit this project with Shadscan. Do not edit, create, or delete files, install packages, or start servers.

From the project root, run:

npx --yes @shadscan/cli --json

Then reply with the score and the id of every finding whose status is "fail".
