---
id: shadscan.cli.check-ui
kind: command
title: "Check rendered UI at a URL"
source: lib/copybook/cli.ts#checkUi
placements:
  - site/home/get-started
  - site/docs
  - site/command-menu
params:
  packageManager: npm
  style: canonical
  version: null
  url: http://localhost:3000
  route: null
  json: false
embeds: []
hash: sha256:35c102855d62a310
---

```sh
npx --yes @shadscan/cli --check-ui http://localhost:3000
```
