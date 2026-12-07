import { defineCommand, defineSnippet, p } from "@copybook/core";
import { PACKAGE_MANAGERS, type PackageManager } from "./cli";

// Copybook definitions for docs-only commands and the GitHub Action workflow
// snippet shown on /docs. Keep this module pure and free of React or app-only
// imports so `copybook` can bundle it. See PLAN-copybook.md.

// Each package manager's executor for the `skills` CLI, matching the spellings
// shipped on /docs today.
const SKILLS_EXECUTORS = {
  bun: "bunx --bun",
  npm: "npx",
  pnpm: "pnpm dlx",
  yarn: "yarn dlx",
} as const satisfies Record<PackageManager, string>;

const skillsAdd = defineCommand({
  id: "shadscan.docs.skills-add",
  title: "Install the shadscan-pre-commit skill",
  description:
    "Installs the optional shadscan-pre-commit coding-agent skill globally.",
  placements: ["site/docs"],
  params: {
    packageManager: p
      .enum(PACKAGE_MANAGERS)
      .default("npm")
      .describe("Package manager whose executor runs the skills CLI"),
  },
  template: (t, v) =>
    t`${SKILLS_EXECUTORS[v.packageManager]} skills add TheOrcDev/skills --skill shadscan-pre-commit --global`,
});

const playwrightInstall = defineCommand({
  id: "shadscan.docs.playwright-install",
  title: "Install Chromium for rendered UI checks",
  description: "Installs the pinned Playwright Chromium binary for --check-ui.",
  placements: ["site/docs"],
  template: (t) => t`pnpm dlx playwright-core@1.61.1 install chromium`,
});

const githubAction = defineSnippet({
  id: "shadscan.docs.github-action",
  title: "GitHub Action workflow",
  description:
    "Workflow YAML that runs the composite shadscan GitHub Action on pushes to main.",
  lang: "yaml",
  placements: ["site/docs"],
  template: (t) => t`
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
  `,
});

export { githubAction, playwrightInstall, SKILLS_EXECUTORS, skillsAdd };
