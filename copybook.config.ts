import { defineConfig } from "@copybook/cli";

// Copybook catalogs the commands and agent prompts shadscan shows people.
// Snapshots in copybook/snapshots are written by `pnpm copybook:snapshot`,
// never by hand. See PLAN-copybook.md and https://copybook.dev/llms.txt.
export default defineConfig({
  content: ["lib/copybook/**/*.ts", "copybook/definitions/**/*.ts"],
  placements: {
    "site/home/get-started": { route: "/" },
    "site/docs": { route: "/docs" },
    "site/scan": { route: "/scan" },
    "site/command-menu": { description: "Cmd/Ctrl+K menu on every page" },
    "cli/handoff": {
      description: "--prompt, --apply, post-scan menu, GitHub Action issue",
    },
  },
  usage: { include: ["app/**/*.tsx", "components/**/*.tsx"] },
});
