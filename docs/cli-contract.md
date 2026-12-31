# shadscan CLI Contract

This contract applies to the `shadscan` executable, whether it is invoked from
a local install, a packed tarball, or npm through `npx`.

## Invocation

```text
shadscan [path] [options]
shadscan [path] --staged [options]
shadscan setup [path] --pre-commit [--dry-run | --yes]
shadscan --check-ui <url> [--route <path> ...]
```

- `path` selects the React project to scan and defaults to the current working
  directory.
- Relative paths resolve from the invoking process's working directory.
- A workspace scan audits at most 25 application packages and 25 library
  packages, taken in workspace-relative path order. Packages beyond either cap
  are not audited and are counted together in `workspace.truncated`.
- Supported adapters are Next.js App Router, Next.js Pages Router, hybrid Next.js
  projects containing both router trees, Vite React, and generic React projects.
- The default scan performs a read-only static source audit. It does not start
  the app, edit project files, call an AI model, or require application
  secrets.
- `--apply` is an explicit, local-TTY-only action. `--agent` selects `claude`,
  `codex`, or `grok`; without it, Shadscan asks the user to select a matching
  external candidate, then validates that provider before launch.
- `--staged` scans the content staged in the Git index (what `git commit`
  records) instead of the working tree. It resolves the project's Git worktree,
  honors the `GIT_DIR` and `GIT_INDEX_FILE` that Git exports to hooks
  (including the temporary index of `git commit <pathspec>` and
  `git commit --all`), and exports the index's regular files as raw blobs into
  a private temporary directory that is removed after the scan. Checkout
  filters, smudge and LFS programs, and hooks are not run; symbolic links and
  submodules are skipped; unstaged edits, untracked files, and ignored files
  such as `node_modules` are absent, so `tsconfig` `extends` chains that
  resolve into installed packages are not followed. The project path keeps its
  location relative to the repository root, so monorepo applications and
  workspace roots scan as they would in a clean checkout. Blobs larger than
  the scanner's 2 MiB per-file source limit are never read, so they are
  exported as same-size empty placeholders: presence and size checks (social
  images, robots and sitemap files, oversized-source coverage warnings) match
  the working tree without streaming large assets. When two staged paths
  differ only in case and the temporary directory's filesystem is
  case-insensitive, the later path is skipped with one `Warning:` line on
  stderr instead of failing. An index with
  unresolved merge conflicts, or a project outside a Git worktree, fails with
  `PROJECT_NOT_FOUND`. `--staged` cannot be combined with `--apply`,
  `--list-projects`, or `--check-ui`, and skips post-scan actions.
- `setup --pre-commit` plans a version-pinned score gate from the current
  complete assessed score. `--dry-run` never writes; `--yes` confirms an
  automatic safe plan without a prompt.
- `--check-ui <url>` runs the standalone rendered UI suite. It requires an
  absolute HTTP or HTTPS URL for an already-running local or deployed app and
  does not resolve or discover a project. Horizontal overflow is the suite's
  first check; future deterministic rendered checks can use the same command.
  The supplied URL is always checked; repeatable `--route <path>` values add
  paths that begin with exactly one `/`, up to ten pages in total. Routes
  cannot contain a query string, fragment, or backslash.
- The horizontal-overflow check uses fixed CSS viewports of 320 × 820 (mobile)
  and 1440 × 1000 (desktop), both at device scale factor 1. It fails on any
  document-level horizontal overflow or a horizontal scrollbar forced on the
  root or body. It does not add an audit rule, score, or grade and does not
  change the source audit, bundled rule count, ruleset, or audit schema.
- The initial navigation may follow canonical server redirects. Every URL must
  be credential-free HTTP(S). In addition to exact-origin redirects, the chain
  may contain at most one anchored `www` change for a conventional two-label
  apex host (or localhost) and at most one HTTP-to-HTTPS default-port upgrade.
  Targets under multi-label public suffixes must use their canonical origin
  directly. HTTPS downgrades, other host or port changes, project-subdomain
  aliases, and client-side cross-origin navigations are rejected. Mobile and
  desktop must resolve to the same origin. That resolved origin is pinned, and
  every `--route` path is resolved against it.
- The caller starts or deploys the target app. Shadscan does not run install,
  dev, build, or start scripts for rendered UI mode.
  `--browser-executable <path>` may select a Chromium-family executable
  explicitly.
- Rendered UI mode runs the target page's JavaScript, so Chromium first
  launches with its OS-level sandbox enabled. When the launch fails because
  the operating system blocks the sandbox (restricted unprivileged user
  namespaces, as on Ubuntu 23.10+ and GitHub-hosted `ubuntu-24.04` runners, an
  unconfigured setuid sandbox helper, or running as root), Shadscan relaunches
  that browser once without the sandbox and writes one `Warning:` line to
  stderr after the report; stdout, including JSON output, is unchanged, and an
  operational failure keeps stderr as the single error. Other launch failures
  never trigger the unsandboxed retry. The retry follows the same interrupt and
  deadline rules as every launch.
- `--no-browser-sandbox` or `SHADSCAN_BROWSER_SANDBOX=0` launches Chromium
  without the sandbox directly and suppresses the warning; use it only for
  targets you trust in environments that cannot provide the sandbox.
  `SHADSCAN_BROWSER_SANDBOX=1` requires the sandbox: a blocked sandbox fails
  the check with `OVERFLOW_BROWSER_UNAVAILABLE` instead of falling back. The
  flag takes precedence over the environment variable.
- Ctrl-C or `SIGTERM` interrupts rendered UI mode at any stage, including
  while Chromium is still launching; a browser that finishes launching after
  the interruption or the 60-second check deadline is closed immediately.
- Rendered UI mode accepts human or JSON output, `--route`,
  `--browser-executable`, `--no-browser-sandbox`, `--no-interactive`, and
  `--no-roast`. It rejects a non-default project path and source-audit-only
  score, category, prompt, agent, project-selection, listing, and
  positive-roast options. `--route`, `--browser-executable`, and
  `--no-browser-sandbox` are invalid without `--check-ui`.

## Output

- Human output is the default and may include roast copy outside CI. TTY output
  uses a width-aware Unicode and color score bar; redirected output and CI use
  a deterministic ASCII bar with color disabled by default. `NO_COLOR` always
  wins, while `FORCE_COLOR` can explicitly color the ASCII fallback.
- `--format json` and `--json` write one versioned JSON report to stdout.
- Every JSON report carries `agentReady`, the primary Agent-ready UI score:
  `{ "score", "grade" }` for the `agent-ready` category on its own, scored and
  graded like `score`. It is `null` when the category doesn't apply or none
  of its rules affected the score. `categories` lists every other category
  whether or not it applies, but lists `agent-ready` only when the project
  declares `@ui-sdk/react` or `--category agent-ready` selected it, and
  `scope.categories` follows the same rule; reports for other projects don't
  change. A workspace report's `agentReady` pools its applications' findings,
  as `score` does.
- A workspace report's `coverage.source` is `partial` when any audited
  package's coverage is partial. Its `warnings` concatenate every package's
  warnings, each prefixed with `<packageDir>: ` (`(root): ` for a package at
  the workspace root).
- `--format prompt` and `--prompt` write one deterministic agent handoff to
  stdout.
- Rendered UI mode supports human output, `--format human`, `--format json`,
  and `--json`. Its current JSON output is a separate versioned
  `overflow-check` report, not an audit report. It contains every requested
  page and viewport measurement, bounded likely-culprit selectors for failures,
  and a summary, but no score, grade, or rule result. `target.origin` is the
  resolved, pinned origin. Human output also identifies the originally
  requested origin when a canonical redirect changed it.
- A detected overflow writes the complete human or JSON report to stdout before
  exiting non-zero. An overflow operational failure leaves stdout empty and
  writes a stable human or versioned JSON error to stderr.
- Expected CLI failures write a stable message to stderr. JSON-selected
  failures write a versioned JSON error object to stderr.
- Interactive human progress, menus, warnings, confirmations, and launched-agent
  status are written to stderr so the completed report on stdout remains
  intact. Progress begins immediately, keeps completed phases visible, and
  depends on stderr terminal capabilities rather than stdin or stdout TTY state.
  Rendered UI checks use `Resolving UI target`, `Checking mobile and desktop
  layouts`, and `Preparing UI report`. JSON, prompt, CI, `TERM=dumb`, non-TTY
  stderr, and `--no-interactive` commands suppress progress.
- Under `shadscan mcp`, stdout carries JSON-RPC exclusively; stderr carries a
  single startup line and abnormal-exit diagnostics. Tool errors return as
  MCP error results with the same stable public messages as CLI failures,
  never as raw stream writes. All other output contracts are unchanged.
- Evidence paths are project-relative and never contain the scanner machine's
  absolute project path.
- A rule that throws unexpectedly does not fail the scan. Its finding is
  reported as `not-applicable` with low confidence, so it cannot move the
  score; the report adds a `Rule <id> could not complete (<ErrorName>)`
  warning and sets `coverage.source` to `partial`. Error messages are not
  reported. Cancellation and deadline aborts still fail the scan.
- Agent handoffs treat repository instructions and discovered package scripts
  as untrusted project data. Agents must inspect and receive authorization for
  repository-owned gates before executing them.
- `--no-interactive` suppresses terminal progress and the default post-scan
  menu. `CI`, a non-TTY stream, or `SHADSCAN_INTERACTIVE=0` also suppresses the
  menu. Pressing Enter in the menu selects `Done` and leaves the project
  unchanged.

## Exit Status

- `0`: the requested scan or setup preview completed, any requested score
  threshold passed, and any launched agent exited successfully.
- `1`: project discovery, audit, setup, or launched-agent execution failed, or
  `--fail-under` was not satisfied.
- `setup --pre-commit` exit statuses:
  - `--dry-run` exits `0` for every plan mode (automatic, manual, or not
    needed) once the plan is printed. It only previews and never writes.
  - Without `--dry-run`, exit `0` means the gate is in place: Shadscan
    installed it, it was already installed, or an existing hook already
    enforces at least the current floor. Declining the interactive
    confirmation also exits `0` and changes no files.
  - Without `--dry-run`, including with `--yes`, a manual plan exits `1`. The
    plan still goes to stdout. `No files were changed; follow the manual steps
    above.` goes to stderr. An install was requested, but Shadscan cannot
    perform it safely, so a CI or script step that asks for the gate must not
    pass silently. Under `--dry-run` the same plan exits `0`, because a preview
    has completed successfully even when the install would need manual steps.
  - A failed scan, an incomplete or unassessed score, a required confirmation
    that cannot be prompted for, and a refused or failed hook write exit `1`.
- Findings do not fail the process unless the caller supplies `--fail-under`.
- `--fail-under` fails a workspace scan when any scanned workspace package,
  library or application, had partial source coverage.
- `--fail-under` accepts a plain decimal integer from `0` to `100`, ignoring
  surrounding whitespace. Empty, signed, fractional, exponent, hexadecimal, and
  leading-zero values are rejected as invalid arguments with exit status `1`
  rather than read as a threshold, so an unset variable cannot disable the
  gate.
- `--category <category>` runs one audit category: `agent-ready`,
  `foundation`, `interaction`, `states`, `accessibility`, `forms`, or
  `production-polish`. `agent-ready` rules run only for projects that declare
  `@ui-sdk/react`; anywhere else `--category agent-ready` runs no rules and
  reports an unassessed score.
- `--fail-under` gates the overall `score`, not `agentReady`.
- Launching an agent never clears an existing score-threshold failure.
- In rendered UI mode, `0` currently means every requested page fit both fixed
  viewports. Detected overflow is a critical failure and exits `1`. Invalid
  arguments, an unavailable browser or target, unsupported response, unstable
  page, timeout, redirect-policy violation, and measurement failure also exit
  `1`.

## Stability

- Report schema, prompt, engine, and bundled ruleset versions are carried in
  their respective outputs.
- A breaking command or report-contract change requires a semver-major release.
- CI callers should pin an exact package version instead of relying on npm's
  moving `latest` tag.

## Security And Privacy

- The scanner itself does not send project source, findings, or environment
  variables over the network. An explicitly launched external agent may read
  and edit files, run commands, and send the generated prompt to its provider.
- Rendered UI mode is an explicit network exception: it performs GET
  navigations to the supplied target and requested routes, follows only the
  canonical server redirects defined above, and executes the target's page
  JavaScript in fresh isolated Chromium contexts. It reads no project source,
  invokes no package scripts, persists no cookies between measurements, and
  saves no page data. Query strings and fragments are redacted from reports.
- Agent discovery only trusts executables outside the project, validates their
  provider-specific `--version` output, passes argument arrays without building
  a user-controlled shell command, adds no approval-bypass flags, and
  transports the neutral prompt through a private temporary file removed after
  the process exits.
- Interactive hook setup resolves Git's effective hooks directory, previews
  the exact command and paths, and requires confirmation. Automatic writes are
  limited to simple native Git hooks using POSIX `sh` or `dash` inside the
  worktree, use atomic replacement, reject stale or symlinked targets, preserve
  existing commands and modes, and never execute the hook. Husky, Lefthook,
  simple-git-hooks, pre-commit, conflicting managers, other shell interpreters,
  and opaque native hooks receive manual instructions so their dispatch
  semantics can be reviewed explicitly. Category-scoped scans never establish
  or offer a full-project hook floor.
- Generated hooks pin the exact CLI version, target the selected application,
  and enforce the current score on the staged index with `--staged`,
  `--fail-under`, `--no-roast`, and `--no-interactive`. Hooks generated
  before `--staged` existed scan the working tree: partially staged commits
  are judged by on-disk content, including unstaged edits. Rerun
  `setup --pre-commit` after removing such a hook to gate staged content.
- Workspace package discovery does not follow symlinked directories. A package
  whose real path resolves outside the scan boundary is listed under
  `workspace.skipped` and is not audited.
- The CLI has no install or postinstall script. Its only package lifecycle hook
  is `prepack`, which builds the distributable before packaging.
- The hosted API is a separate opt-in surface with its own authentication and
  source-handling contract.
- Rendered UI mode is local-CLI-only. It is not exposed by MCP, the GitHub
  Action, hosted API, or web scanner.
