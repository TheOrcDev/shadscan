import { defineConfig } from "@copybook/cli";

// Copybook catalogs the commands and agent prompts shadscan shows people.
// Snapshots in copybook/snapshots are written by `pnpm copybook:snapshot`,
// never by hand. See PLAN-copybook.md and https://copybook.dev/llms.txt.
export default defineConfig({
  content: ["lib/copybook/**/*.ts", "copybook/definitions/**/*.ts"],
  // Copybook-engine evals (`pnpm copybook:eval`). Agents, trials (3), and the
  // per-trial spend cap ($2) live in copybook/verify/agents.ts
  // (evalAgents, EVAL_DEFAULTS); Copybook's config only takes the globs.
  // Evals run on Warchief only; see docs/copybook-evals.md.
  verify: ["copybook/verify/**/*.verify.ts"],
  placements: {
    "site/home/get-started": { route: "/" },
    "site/docs": { route: "/docs" },
    "site/scan": { route: "/scan" },
    "site/command-menu": { description: "Cmd/Ctrl+K menu on every page" },
    "cli/handoff": {
      description: "--prompt, --apply, post-scan menu, GitHub Action issue",
    },
  },
  // lib/agent-prompt.ts renders the audit prompt for the site components.
  usage: {
    include: ["app/**/*.tsx", "components/**/*.tsx", "lib/agent-prompt.ts"],
  },
});
