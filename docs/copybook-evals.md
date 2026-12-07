# Copybook evals

`pnpm copybook:eval` gives shadscan's agent prompts to real coding agents and
checks what they did. It runs Copybook-engine evals (`copybook eval`) on
**Warchief only**, through the Claude Hub, with no API key anywhere. Plan and
decisions: [`PLAN-copybook.md`](../PLAN-copybook.md) ("Slice 7" and "Evals on
Warchief").

Evals never run in GitHub Actions, on a schedule, or on the Mac. There is no
CI job for them.

## Run it

From a Claude Hub worker thread on Warchief (started with `--account hub`, so
`CLAUDE_CONFIG_DIR` points at the hub profile), in a **disposable git
worktree** checked out at the revision you want to evaluate. Commit the
prompt or CLI change first: the worktree sees only committed work. For a
pull request, use its branch head (here `HEAD` of your PR branch); use
`origin/main` only to evaluate `main`.

```bash
git worktree add --detach ../shadscan-eval-<topic> HEAD
cd ../shadscan-eval-<topic>
pnpm install --frozen-lockfile
pnpm copybook:eval
```

`pnpm copybook:eval` builds the CLI first (`precopybook:eval` runs
`pnpm cli:build`), then runs:

```bash
copybook eval --unsafe-local --engine copybook --agent literal hub-claude-code \
  --budget-usd 10 --history-dir .copybook/eval-history
```

Useful additions (Copybook 0.6.1 flags):

- `--only shadscan.eval.smoke`: one prompt.
- `--changed --base origin/main`: only prompts whose snapshot changed.
- `--trials 1`: override every eval's trial count.
- `--force`: re-run prompts the history says are unchanged.
- `--json`: print the report as JSON.

Remove the worktree when you are done.

## The disposable-worktree rule

The Copybook engine is not containerized: the agent runs with permission
prompts bypassed and full network access. `--unsafe-local` acknowledges that
(decision D1). To keep the blast radius small:

- Each trial copies a template from `copybook/evals/templates/` into a fresh
  temp directory and runs the agent there, never in the repository.
- The hub agent refuses to start in the main checkout, on macOS, in GitHub
  Actions, without `CLAUDE_CONFIG_DIR` (or its `settings.json`), or without
  `claude` on `PATH`. The eval is skipped, and the line
  `hub-claude-code skipped: <reason>` on stderr says why; Copybook's own
  summary line always reads "isn't installed".
- Package-manager shims block installs (see below).

## Agents

Defined in `copybook/verify/agents.ts`:

- `literal`: Copybook's free, deterministic baseline. It runs the prompt's
  embedded commands in order, without an LLM. If the literal steps fail, no
  agent will pass.
- `hub-claude-code` (`hubClaudeCode()`): Claude Code on **Opus 5.5**
  (`claude-opus-5-5`, decision D3), never Sonnet. It runs
  `claude -p <prompt> --output-format stream-json --verbose
  --permission-mode bypassPermissions --no-session-persistence --bare
  --settings <settings.json> --model claude-opus-5-5 --max-budget-usd <cap>`.

Copybook's built-in `claudeCode()` adapter cannot reach the hub: it drops
`CLAUDE_CONFIG_DIR` and passes `ANTHROPIC_API_KEY` through instead.

### Hub authentication, and how secrets stay out

- The adapter's environment allowlist is `CLAUDE_CONFIG_DIR` and
  `ANTHROPIC_BASE_URL` only, on top of Copybook's base environment (`HOME`,
  `LANG`, `PATH`, `TERM`, `TMPDIR`, `USER`, and `npm_config_*`). Any variable
  whose name looks like a credential (`API_KEY`, `AUTH`, `TOKEN`, `SECRET`,
  `PASSWORD`, `CREDENTIAL`, `COOKIE`) is removed before the agent starts,
  including `ANTHROPIC_API_KEY`.
- `--bare` keeps the hub profile's `CLAUDE.md`, hooks, plugins, and MCP
  servers out of the agent under test. `--settings` gives back only the hub
  settings: the base URL and the `apiKeyHelper`, which Claude Code runs
  itself. The adapter never reads the key, and the eval config holds none.
- Each trial copies the hub profile's `settings.json` into a throwaway
  config directory inside the trial's sandbox and points `CLAUDE_CONFIG_DIR`
  there. Claude Code writes session state into its config directory
  (`.claude.json`, `sessions/`, `backups/`, spilled tool results); this keeps
  all of it out of the real hub profile, and the agent never sees the
  profile's path. The directory is deleted when the trial ends.
- Both `--bare --settings` against the real profile and the throwaway
  directory authenticate through the hub (`apiKeySource: "apiKeyHelper"` in
  the stream's `init` event). The adapter uses both together.

Never print `settings.json` or the key helper's output, and never add a key
to the repository, CI, an env file, or the eval config.

## Sandboxes and shims

`copybook/verify/sandbox.ts` and `copybook/verify/shims/shadscan.mjs`:

- **Templates**: `copybook/evals/templates/single-app/` (a small Next.js App
  Router shadcn app that fails exactly one rule, `icon-buttons-have-labels`)
  and `copybook/evals/templates/monorepo/` (`apps/web`, the React library
  `packages/ui`, and the non-React `packages/tokens`). They have no
  `node_modules` and are only ever scanned by the built CLI. Their manifests
  are stored as `package.template.json`, so shadscan's own scans of this
  repository (`pnpm ci:audit-self`, hosted scans) never discover them as
  projects. Before the agent starts, each trial renames them to
  `package.json` and `git init`s the sandbox with one commit, so
  `git status` shows exactly what the agent changed.
- **Shims**: `npx`, `pnpm`, `yarn`, `bunx`, `npm`, and `bun` all go through
  `shims/shadscan.mjs`:
  - A call that names `@shadscan/cli` (any version, and every spelling the
    site and CLI use, such as `npx --yes`, `pnpm dlx`,
    `yarn dlx [--quiet] --package @shadscan/cli shadscan`, and `bunx`) runs
    this repository's `packages/cli/dist/cli.js` with the same CLI
    arguments.
  - `--check-ui` prints a passing report for the requested URL and routes,
    built from `shims/check-ui-report.json` in the CLI's report schema. No
    Chromium starts.
  - Anything else exits 1 and is recorded. No network installs.
- Copybook records every shimmed call. The shim also appends one JSON line
  per call to the sandbox's `shims/shadscan-calls.jsonl` (assertions read
  it) and to `.copybook/eval-shim-calls.jsonl`, which keeps the record after
  the sandbox is gone.

The agent itself still has network access; the shims only stop package
installs and downloads through those executors.

## Budgets

- Real evals use `EVAL_DEFAULTS` from `copybook/verify/agents.ts`:
  `trials: 3`, `passRate: 0.67`, `maxCostUsd: 2` per trial (passed to
  Claude Code as `--max-budget-usd`), and a 15-minute timeout.
- Each run stops starting trials after `--budget-usd 10`.
- Claude Code computes `total_cost_usd` from token usage, so hub runs report
  a cost even though the hub bills no one per call. Treat it as a cap on
  work, not an invoice.
- The smoke eval (`copybook/verify/smoke.verify.ts`) runs one trial per
  agent; a full run costs a few cents.

## Results

- `.copybook/results/eval.json`: the last run's report.
- `.copybook/results/evals/<prompt id>/<agent>-<trial>.log`: each trial's
  transcript (Claude Code's `stream-json` output).
- `.copybook/eval-history/<prompt id>.jsonl`: one line per prompt and agent
  per run. An unchanged prompt and agent version is reported as `cached`
  unless you pass `--force`.
- `.copybook/eval-shim-calls.jsonl`: every shimmed executor call.

All of `.copybook/` is gitignored. Paste `copybook report`'s "Agent evals"
table, or the run's summary lines, into the pull request that changed the
prompt.

## When to run

On any pull request that changes the `shadscan.site.audit-prompt` or
`shadscan.cli.handoff` snapshots, and before each CLI release that bumps
`AGENT_PROMPT_VERSION`. Not nightly, and not in GitHub Actions.

## Writing an eval

Add a `*.verify.ts` file under `copybook/verify/` (the config's `verify`
glob) that exports `defineEval(prompt, { ... })` with `agents: evalAgents()`,
`shims: shadscanShims()`, a `sandbox.template` from `TEMPLATES`, and
`EVAL_DEFAULTS`. Assertions can use Copybook's `ran`, `notRan`, `ranInOrder`,
`fileContains`, `succeeds`, and `assertThat`, plus `readShimRecords` and
`changedFiles` from `copybook/verify/sandbox.ts`. Slice 8 adds the audit
prompt eval and slice 9 the CLI handoff eval.
