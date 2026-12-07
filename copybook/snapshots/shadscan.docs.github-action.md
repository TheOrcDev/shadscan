---
id: shadscan.docs.github-action
kind: snippet
title: "GitHub Action workflow"
source: lib/copybook/docs.ts#githubAction
placements:
  - site/docs
params: {}
embeds: []
hash: sha256:00abbd2f6f1ea5ef
---

```yaml
name: shadscan
on:
  push:
    branches: [main]

permissions:
  contents: read
  issues: write # only needed with create-issue

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: TheOrcDev/shadscan@main
        with:
          path: .
          version: 0.18.0 # pin an exact CLI version
          fail-under: "80"
          create-issue: "true"
```
