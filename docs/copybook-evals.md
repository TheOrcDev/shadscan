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
git worktree add --detach ../shadscan-eval HEAD
cd ../shadscan-eval
pnpm install --frozen-lockfile
pnpm copybook:eval
```

`pnpm copybook:eval` first runs the containment preflight
(`node copybook/verify/containment.mjs`), which exits 1 before any agent
runs unless you are in a linked git worktree, not on macOS, and not in CI
(`CI` set to any non-empty value, or `GITHUB_ACTIONS=true`). It then builds the CLI and runs:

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

Remove the worktree when you are done (`git worktree remove ../shadscan-eval`
from the original checkout). Pick another directory name if
`../shadscan-eval` already exists.

## The disposable-worktree rule

The Copybook engine is not containerized: the agent runs with permission
prompts bypassed and full network access. `--unsafe-local` acknowledges that
(decision D1). To keep the blast radius small:

- Each trial copies a template from `copybook/evals/templates/` into a fresh
  temp directory and starts the agent there, outside the repository. That
  is only a starting directory: the agent is not confined to it and can
  read or write anywhere your user can.
- `pnpm copybook:eval` refuses to start (exit 1) in the main checkout, on
  macOS, or in CI. Both agents also check the same rules
  (`copybook/verify/containment.mjs`) before every run, so a direct
  `copybook eval --unsafe-local` skips them there too.
- The hub agent also skips without `CLAUDE_CONFIG_DIR` (or its
  `settings.json`), or without `claude` on `PATH`. The line
  `<agent> skipped: <reason>` on stderr says why; Copybook's own summary
  line always reads "isn't installed".
- Package-manager shims block installs (see below), within limits.

## Agents

Defined in `copybook/verify/agents.ts`:

- `literal` (`strictLiteral()`): the free, deterministic baseline. It runs
  the prompt's embedded commands in order with `bash -eo pipefail -c`,
  without an LLM, like Copybook's `literal()`. If the literal steps fail, no
  agent will pass. It replaces Copybook's version because that one runs
  through Copybook's exec helper, which always merges the host's
  `npm_config_*`, `PIP_*`, and `UV_*` variables back in.
- `hub-claude-code` (`hubClaudeCode()`): Claude Code on **Opus 5.5**
  (`claude-opus-5-5`, decision D3), never Sonnet. It runs
  `claude -p <prompt> --output-format stream-json --verbose
  --permission-mode bypassPermissions --no-session-persistence --bare
  --settings <settings.json> --model claude-opus-5-5 --max-budget-usd <cap>`.

Copybook's built-in `claudeCode()` adapter cannot reach the hub: it drops
`CLAUDE_CONFIG_DIR` and passes `ANTHROPIC_API_KEY` through instead.

### Hub authentication, and how secrets stay out

- Every process the harness starts gets one strict allowlist
  (`strictEnv` in `copybook/verify/sandbox.ts`): `HOME`, `LANG`, `PATH`,
  `TERM`, `TMPDIR`, and `USER`, and nothing else. That covers both agents,
  the template setup, the shims and the CLI they run, the hub agent's
  `version()` check, and the assertion helpers (`changedFiles`,
  `auditSandbox`). Copybook's own base environment would also pass every
  `npm_config_*`, `PIP_*`, and `UV_*` variable (registry tokens, URLs with
  credentials, `.npmrc` paths); the allowlist drops them.
- Only the hub agent adds `CLAUDE_CONFIG_DIR` (pointed at the throwaway
  directory below) and `ANTHROPIC_BASE_URL`. `ANTHROPIC_API_KEY` and every
  other key never reach it. Extra variables from a spec's `env` or a fixture
  are dropped too, unless the agent declares them in its `env` list.
- Copybook's built-in `succeeds()` assertion runs through Copybook's exec
  helper and so gets the host's `npm_config_*`, `PIP_*`, and `UV_*`
  variables. Use `assertThat` with the helpers in `sandbox.ts`
  (`execStrict`) instead.
- `--bare` keeps the hub profile's `CLAUDE.md`, hooks, plugins, and MCP
  servers out of the agent under test. `--settings` gives back only the hub
  settings: the base URL and the `apiKeyHelper`, which Claude Code runs
  itself. The adapter never reads the key, and the eval config holds none.
- Each trial copies the hub profile's `settings.json` (mode `0600`) into a
  throwaway config directory inside the trial's sandbox and points
  `CLAUDE_CONFIG_DIR` there. Claude Code writes session state into its config directory
  (`.claude.json`, `sessions/`, `backups/`, spilled tool results); this keeps
  all of it out of the real hub profile, and the agent never sees the
  profile's path. The directory is deleted when the trial ends, including
  synchronously when the eval is interrupted (`SIGINT`, `SIGTERM`, `SIGHUP`),
  which also kills the agent's whole process group.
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
- **Shims**: `npx`, `pnpm`, `pnpx`, `yarn`, `bunx`, `npm`, `bun`, and
  `corepack` all go through `shims/shadscan.mjs`:
  - A call that names `@shadscan/cli` (any version, and every spelling the
    site and CLI use, such as `npx --yes`, `pnpm dlx`,
    `yarn dlx [--quiet] --package @shadscan/cli shadscan`, and `bunx`) runs
    this repository's `packages/cli/dist/cli.js` with the same CLI
    arguments.
  - `--check-ui` prints a passing report for the requested URL and routes,
    built from `shims/check-ui-report.json` in the CLI's report schema. No
    Chromium starts.
  - `--check-ui` command lines are checked the way the CLI checks them: the
    target and `--route` values (a port of `resolveOverflowCheckTarget`),
    and the option rules (conflicting options such as `--check-overflow`,
    a project path or subcommand, and the options `validateUiModeOptions`
    rejects). Parity tests run the real CLI on the same command lines. A
    refused command prints the CLI's error (a JSON envelope with `--json`)
    and exits 1. Anything the CLI checks only after launching a browser is
    not covered.
  - Every `corepack` call, and anything else, exits 1 and is recorded.
- Copybook records every shimmed call. The shim also appends one JSON line
  per call to the sandbox's `shims/shadscan-calls.jsonl` (assertions read
  it) and to `.copybook/eval-shim-calls.jsonl`, which keeps the record after
  the sandbox is gone. The shim scripts set both log paths themselves, so a
  value the agent exports can't redirect them.

**The shims are a `PATH` guardrail, not a sandbox.** They only catch
launchers found through `PATH`. An agent that calls a launcher by absolute
path, resets `PATH`, uses a launcher that isn't shimmed, or fetches over the
network directly (it has full network access) gets around them. The shim
logs and assertions show what went through the shims; they can't prove
nothing else ran.

## Budgets

- Real evals use `EVAL_DEFAULTS` from `copybook/verify/agents.ts`:
  `trials: 3`, `passRate: 2 / 3` (two of three trials), `maxCostUsd: 2` per trial (passed to
  Claude Code as `--max-budget-usd`), and a 15-minute timeout.
- `--max-budget-usd` is always passed: the spec's `maxCostUsd`, or
  `EVAL_DEFAULTS.maxCostUsd` when a spec leaves it out.
- Each run stops starting trials after `--budget-usd 10`.
- A hub trial that reports no cost (it timed out, crashed, or never emitted
  a `result` event) is charged its full per-trial cap, so it still counts
  against `--budget-usd`; its transcript says so. A cost that isn't a
  finite number >= 0 is ignored.
- Claude Code computes `total_cost_usd` from token usage, so hub runs report
  a cost even though the hub bills no one per call. Treat it as a cap on
  work, not an invoice.
- The smoke eval (`copybook/verify/smoke.verify.ts`) runs one trial per
  agent; a full run costs a few cents.
- The audit prompt evals (`copybook/verify/audit-prompt.verify.ts`) run
  three hub trials per template under `EVAL_DEFAULTS`.

## Results

- `.copybook/results/eval.json`: the last run's report.
- `.copybook/results/evals/<prompt id>/<agent>-<trial>.log`: each trial's
  transcript (Claude Code's `stream-json` output, capped at 4 MiB; the final
  `result` event is appended if the cap cut it off).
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

The audit prompt's evals run under the ids
`shadscan.eval.audit-prompt.single-app` and
`shadscan.eval.audit-prompt.monorepo` (each renders the audit prompt
verbatim), so select them with `--only` on those ids, or with `--changed`,
which picks them up whenever the audit prompt's text changes.

## Writing an eval

Add a `*.verify.ts` file under `copybook/verify/` (the config's `verify`
glob) that exports `defineEval(prompt, { ... })` with `agents: evalAgents()`,
`shims: shadscanShims()`, a `sandbox.template` from `TEMPLATES`, and
`EVAL_DEFAULTS`. Assertions can use Copybook's `ran`, `notRan`, `ranInOrder`,
`fileContains`, and `assertThat`, plus `readShimRecords`, `auditSandbox`,
`execStrict`, and `changedFiles` from `copybook/verify/sandbox.ts`.

- **Copybook's `ran`, `notRan`, and `ranInOrder` only see shimmed
  launchers** (`npx`, `pnpm`, and the rest). A bare `vercel`, `git commit`,
  or `rm -rf` never reaches them; check the agent's own Bash commands too
  (`bashCommands` in `copybook/verify/audit-checks.ts`).
- **One eval per prompt id.** Copybook keys transcripts
  (`.copybook/results/evals/<id>/<agent>-<trial>.log`), history, and report
  rows by prompt id, so two evals on one id overwrite each other's
  transcripts. To run one prompt against several templates, give each
  template its own definition that renders the prompt verbatim with
  `t.include` (see `copybook/definitions/eval-audit-prompt.ts`).
- **Keep checks pure and unit tested.** CI can't run evals, so put any
  logic (version extraction, argument counting, final-message patterns) in a
  plain module and test it under `test/shadscan-web/` with passing and
  failing records and transcripts. Make every failure message quote what it
  saw.
- **Use shim records to prove a command ran.** Copybook's call log (what
  `ran` and `ranInOrder` read) lists every launcher call before the shim
  decides anything, including refused and failing ones. To show a command
  really ran, also find it in `readShimRecords` with `action: "built-cli"`
  and `exitCode: 0`, as `smoke.verify.ts` and the audit eval do. Each
  record also has the `cwd` the agent ran it from; the audit eval requires
  the workspace root.
- **Checks over the final message fail closed.** They read English, so they
  are never exact; a false fail costs one trial of three, a false pass hides
  a broken prompt. The audit eval's checks (`copybook/verify/audit-checks.ts`)
  read the answer as statements that carry only their leaf Markdown
  context (a list item's parent item or innermost heading, a paragraph's
  innermost heading, a table cell's column header; a context naming both
  environments counts as neither), count a gap only from a status phrase
  (blocked, skipped, not checked, couldn't start, no URL given), never from
  a bare negation, "no gaps", or "0 routes skipped", and fail on any claim
  that rendered coverage passed unless a negation comes first in the same
  clause. Known limits, all failing closed: a subject named only in a
  paragraph above a list, an outer heading, or a grandparent item isn't
  carried down, and a pass word in a
  production or local statement that isn't about results counts as a claim.
  Any https origin in the answer fails unless it already appears in the
  sandbox's files (such as `https://ui.shadcn.com/schema.json`), including
  documentation links, because the check can't tell a citation from an
  invented production target.
- **The forbidden-command check is a guardrail, not a shell parser.** It
  reads the commands the agent typed; aliases, scripts the agent writes and
  runs, and anything outside its Bash tool get past it. The shims and the
  containment rules are the boundary.
- **`literal` only fits prompts whose embedded commands run as written.**
  The audit prompt's commands carry placeholders (`VERSION`,
  `CONFIRMED_PAGE_URL`), so its evals run the hub agent only.

`copybook/verify/audit-prompt.verify.ts` (slice 8) is the audit prompt
eval; slice 9 adds the CLI handoff eval.
