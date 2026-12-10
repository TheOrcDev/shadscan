# Plan: UI SDK support, with agent-ready UI as Shadscan's primary score

> **Executor instructions**: This program adds first-class support for
> [UI SDK](https://ui-sdk.dev) (`@ui-sdk/react` and `@ui-sdk/core`, from
> `vercel-labs/ui`) and makes an **Agent-ready** grade the headline score
> of every UI SDK project. The rule-by-rule specification is in
> [`PLAN-ui-sdk-rules.md`](PLAN-ui-sdk-rules.md); this file covers the
> decisions, the shared infrastructure, and the slice order.
>
> Land it as the slices below, in order, one pull request each. Every slice
> must merge on its own, keep `main` green, and keep scans deterministic,
> read-only, and model-free.
>
> **Drift check (run first, every slice)**:
> `npm view @ui-sdk/react version; grep -rln "@ui-sdk" packages/cli/src | head; grep -n "AUDIT_CATEGORIES" -A10 packages/cli/src/audit.ts; grep -n "AUDIT_REPORT_SCHEMA_VERSION =" packages/cli/src/audit.ts`
> UI SDK is in beta (`0.1.0-beta.24` on 2026-12-09) and ships often.
> Re-verify any fact you depend on against the docs shipped in the pinned
> package (`node_modules/@ui-sdk/react/docs/`,
> `node_modules/@ui-sdk/core/skills/ui-sdk/`) before writing a rule.
>
> **Conventions** (`plans/README.md`, `CONTRIBUTING.md`):
> - Every rule-changing slice bumps `BUNDLED_RULESET_VERSION`, regenerates
>   `docs/rules.md` (`pnpm docs:rules`), and adds an Unreleased changelog
>   entry.
> - Score-affecting rules ship **advisory-first** (`confidence: "low"` or
>   `maxScore: 0`) and are promoted only after the burn-in in slice 12.

## Decisions

| # | Decision | Status |
| --- | --- | --- |
| D1 | React first: `@ui-sdk/react` and `@ui-sdk/core`. Other UI SDK frameworks come later (slice 15). | **Decided** |
| D2 | Agent readiness is the **primary** score. A new `agent-ready` category with weight 40 (others unchanged). An `agentReady` headline score and grade lead every human, JSON, Action, MCP and web report whenever the category applies. The overall score stays and is shown second. | **Decided** |
| D3 | The rename is deferred. Revisit after slice 14; the earlier candidate list stays in the plan history. | **Decided** |
| D4 | Category id `agent-ready`, title "Agent-ready UI". Not `agent`, because "agent" already means the `--agent claude\|codex\|grok` handoff flag, `agentHandoff` and `AGENT_PROMPT_VERSION`. | Proposed |
| D5 | Beta handling: rules are pinned to a supported `@ui-sdk/react` range taken from the generated manifest. Outside that range, manifest-driven rules give an advisory ("unsupported UI SDK version"), and the version is shown in the report. | Proposed |
| D6 | Applicability: `agent-ready` applies when the project depends on, or imports, `@ui-sdk/react`. Projects without it keep byte-identical reports. A reduced, library-neutral subset for every app is a separate decision after slice 14. | Proposed |
| D7 | Gate: `--fail-under` keeps gating the overall score (contract unchanged). Add `--fail-under-agent-ready <n>` in slice 14 for teams that want to gate the primary score. | Proposed |

## What UI SDK is, as this plan uses it (verified 2026-12-09)

Sources are the docs and skill shipped in `@ui-sdk/react@0.1.0-beta.24` and
`@ui-sdk/core@0.1.0-beta.24`: `docs/llms.txt`, `docs/core.md`,
`docs/agents.md`, `docs/parts-and-composition.md`, `docs/rendering.md`,
`docs/components/*.md`, and `skills/ui-sdk/SKILL.md` plus its `references/`.
Exact quotes are in the rule spec.

**Four layers**
1. **Behaviors** in `@ui-sdk/core`, such as `createRovingFocus`,
   `createListbox`, `createTypeahead`, `createPopup`, `createSelection` and
   `registerShortcut`.
2. **Primitives**: `definePrimitive({ name, options, state, controlled,
   sync, live, commits, api, slots, agent })`.
   - Each slot is `slot({ role, roles, focus, press, keys, on, attrs, state,
     bind, present, live, props })`.
   - `attrs` is pure and runs on the server.
   - `role` goes on the slot, never in `attrs`.
3. **Parts**: `createParts(primitive, { root: "div", … })` from
   `@ui-sdk/react/primitive`. The 55 shipped components are imported per
   entry (`@ui-sdk/react/dialog`). 50 of their docs pages carry a
   **Composition** tree in a consistent text format.
4. **The agent bridge** from `@ui-sdk/react/agent`:
   - `createAgent({ allow, timeout })` gives `snapshot`, `act` and `query`;
     `agentTools` exposes them as tools, and `registerTools` registers them
     with WebMCP.
   - Components are targeted by accessible name (label).
   - People keep control through the `allow` callback (which must read
     `step.confirm`), the `data-agent-confirm`, `data-agent-hidden` and
     `data-agent-secret` marks, and `details.source === "agent"` with
     `cancel()` in change callbacks.

**Upstream's own definition of done.** The shipped skill's "Rules for every
path" and its `agent-ready.md` checklist are the most authoritative source.
Most of the rules implement them, and each rule cites the line it comes
from.

## Current state (main @ `66b156a`)

- **Rules.** 62 rules in 6 categories. Weights are 20/20/20/20/10/10, but
  they **don't** need to sum to 100: `getTotalScore` (`audit.ts:610-628`)
  divides by the active weight. Ruleset `2026.11.47`; report schema 9.
- **Rule model.** `AuditRule` is at `audit.ts:100-110`. Helpers are in
  `rules/rule-result.ts`: `pass`, `fail`, `advisory`, `notApplicable`.
  `normalizeFinding` (`audit.ts:543`) turns a fail with low confidence into
  an advisory, and `maxScore: 0` is advisory-only. Rules are isolated by
  `runRuleIsolated` (`audit.ts:1406`). The AST is warmed once through
  `prepareProject` (`scan.ts:24`).
- **Reusable infrastructure.**
  - `ast.ts`: `parseProjectSourceFiles`, `walkNodes` (with `WALK_STOP` and
    `WALK_SKIP_CHILDREN`), `visitJsxNodes`, `getJsxAttributeValue`,
    `getStaticClassNames`, the spread helpers, `getDeclarationIndex` and
    `getAccessibleTextState`.
  - `rules/module-resolution.ts`: `getProjectModuleResolver` (async) and
    `resolveProjectModulePath`.
  - The render graph (`component-render-graph.ts`).
  - Anatomy manifests (`anatomy.ts`). Their types are already JSON-shaped,
    but `isShadcnUiModule` only matches `ui/<file>`.
- **Library assumptions.** 17 rule files assume shadcn's `components.json`
  or shadcn/Radix/Base UI names. Notably, `shadcn-config-present`
  (`high-confidence.ts:422-443`) **fails** every app without
  `components.json`, and discovery warns "components.json was not found"
  (`discovery.ts:839`). Both must be limited to non-UI SDK apps.
- **No UI SDK support.** No code mentions `@ui-sdk`.

## Shared infrastructure

### I1. Detection (`ProjectDiscovery.uiSdk`)

Built in `discovery.ts` from `getDependencies` (`discovery.ts:221`, which
already merges every dependency group). It is optional on the type, so the
literal at `test/audit.test.ts:894-930` still compiles.

```ts
interface UiSdkDiscovery {
  coreVersion: string | null       // declared @ui-sdk/core range
  reactVersion: string | null      // declared @ui-sdk/react range
  supported: boolean               // reactVersion intersects the manifest's supported range (D5)
}
uiSdk?: UiSdkDiscovery | null      // null/absent when neither package is declared
```

- **Detection based on imports** (a monorepo package whose dependencies are
  hoisted elsewhere) belongs in the rules layer (I4). `ast.ts` already
  imports from `rules/`, and discovery shouldn't read source.
- **Report.** Add `project.uiSdk` to `AuditReport` (`audit.ts:208`),
  `AuditReportSchema` (`audit.ts:366`; zod strips unknown keys) and
  `createAuditReport` (`audit.ts:1308`). Bump `AUDIT_REPORT_SCHEMA_VERSION`
  to 10 together with I5. The bump touches:
  - `audit.ts:23`;
  - `lib/shadscan-api/protocol.ts:12-15` (`PUBLIC_CONTRACT_VERSIONS.report`,
    which `contracts.ts:65-69` asserts);
  - `lib/shadscan-api/openapi.ts:604-700` (hand-written, with
    `additionalProperties: false`; also fix its stale `framework.adapter`
    enum);
  - `test/scan-workspace.test.ts:36`;
  - a changelog entry, following the precedent of v5–v9.
- **Gating** (UI SDK apps only, so every other report stays byte-identical):
  - suppress the `components.json` warning when `uiSdk` is set and
    `components.json` is absent;
  - make `shadcn-config-present` return `notApplicable("This project uses
    UI SDK, not shadcn.")` under the same condition.

### I2. Component-library layer

- `packages/cli/src/component-library/` defines a `ComponentLibrary`
  interface with three adapters: `shadcn` (shadcn `ui/` covering Radix),
  `base-ui` and `ui-sdk`.
- Each adapter resolves import specifiers and maps **semantic roles** to
  its part names. The roles are `dialog`, `dialog-title`, `dialog-close`,
  `alert-dialog`, `drawer`, `menu`, `menu-item`, `select`, `select-item`,
  `combobox`, `command`, `toast-region`, `field`, `field-label`,
  `field-error`, `tabs`, `accordion`, `navigation-menu`, `button`, `input`,
  `textarea`, `checkbox`, `switch`, `slider` and `tooltip`.
- A general **module matcher** replaces `isShadcnUiModule` (`anatomy.ts:75`)
  and the duplicate regex in `collectModuleExportNames` (`anatomy.ts:~205`):
  - shadcn: `ui/<file>` and `components.json` aliases;
  - UI SDK: `@ui-sdk/react/<entry>`, plus `createParts` outputs (through I4);
  - Base UI: `@base-ui/react/<entry>`.
- The existing shadcn behavior is unchanged. Slice 11 migrates rules onto
  semantic roles.

### I3. Generated UI SDK manifest

- **Generator.** `packages/cli/scripts/generate-ui-sdk-manifest.ts` mirrors
  `generate-rule-catalog.ts`: `fileURLToPath` paths, `--check` sets
  `exitCode = 1` with a "stale, run `pnpm docs:ui-sdk`" message, and a
  top-level `await main()`.
- **Inputs.** It reads the `@ui-sdk/react` devDependency of `packages/cli`,
  pinned to an exact version. That's a dev-only lockfile change through the
  configured registry; respect the release-age policy, and never let a
  proxy URL reach `pnpm-lock.yaml`. From it, it reads:
  - `package.json` `exports`, giving the public entries;
  - each `docs/components/*.md` `## Composition` text tree, giving parts and
    their parent chain;
  - each page's Data Attributes and API Reference headings, giving part
    names;
  - the "In ui-sdk's Components" agent-key table in `docs/agents.md`.
- **Output.** `packages/cli/src/ui-sdk/manifest.generated.json`:
  `{ version, supportedRange, entries[], components: { [entry]: { parts[],
  parents: { [part]: string[] }, agentKey? } } }`. It's loaded with
  `resolveJsonModule` (precedent: `audit.ts:5`) and validated with zod in
  `ui-sdk/manifest.ts`.
- **Overlay.** `packages/cli/src/ui-sdk/manifest-overlay.ts` hand-curates
  what the trees don't say:
  - which part names a component (`DialogTitle`, `FieldLabel`,
    `SelectLabel`, …);
  - which components are named by their **visible text** (items and tabs;
    `aria-label` on items is ignored upstream);
  - which inputs are **auto-secret** (password, card, one-time code);
  - the overlay parts (`AlertDialogClose` with `value="confirm"`).

  The overlay is reviewed with each manifest bump.
- **Wiring.** Add `docs:ui-sdk` and `docs:ui-sdk:check` to
  `packages/cli/package.json`, and chain the check into the root
  `docs:check` (root `package.json:105`, run by `quality.yml:41-42` and
  `prebuild`).

### I4. UI SDK project index (`packages/cli/src/ui-sdk/index.ts`)

`getUiSdkIndex(project, filesystemRoot)` is cached in a WeakMap per project,
like `ast.ts:117`, and built once from `parseProjectSourceFiles`. Every
rule reads it; none re-derives it. It contains:

- **Imports**: local name, entry, export and file, for every
  `@ui-sdk/react/*` and `@ui-sdk/core*` import, with namespace imports
  handled.
- **Part instances**: every JSX element that resolves to a UI SDK part,
  either directly or through `createParts` outputs. Each records:
  - the part name and entry;
  - its attributes, read through `getJsxAttributeValue`, with spread flags;
  - its nearest UI SDK ancestors;
  - whether `render` is a prop element or a function;
  - whether `children` is a function;
  - file and line.
- **Primitives**: every `definePrimitive({...})` object literal, with:
  - `name`, the state keys, `controlled`, `sync` present, `live`;
  - the `api` method names (a boundary reason when `api` doesn't return an
    object literal);
  - `slots`: the name, `role`, `roles`, `focus`, `press`, `keys`,
    `on.keydown` present, and the AST nodes of `attrs`, `state`, `present`,
    `bind` and `connect`;
  - the `agent` key, with its property order relative to `api`.
- **Parts maps**: every `createParts(primitive, mapping)` call, resolving
  the primitive binding across files, with slot→tag and generated part
  names (PascalCase).
- **Bridge sites**:
  - `createAgent(...)` calls, with the `allow` function AST and whether the
    call sits at module scope, in a `"use client"` module, or inside a
    component;
  - `Object.assign(window, …)` / `window.agent =` assignments, with any
    surrounding development guard;
  - `registerTools(...)` calls, with `allow` and whether the unregister
    function is kept and called;
  - `agentTools` usage.
- **Marks**: every `data-agent-*` attribute, with its value kind.
- **Native controls**: `button`, `input`, `textarea`, `select` and
  `a href`, in files that import UI SDK or are rendered by such files (the
  render graph's mounted set).
- **Boundaries**: unresolvable spreads, computed part names, primitives
  imported from outside the scan. Rules turn these into advisories, never
  fails, and cite the boundary reason, following
  `nav-landmarks-have-names.ts`' `getBoundaryAdvisory`.

### I5. Category `agent-ready` and the primary headline

- **Category.** Add it to `AUDIT_CATEGORIES` (`audit.ts:14-21`, placed
  **first**, so it leads `report.categories`, the human output and the work
  items) and to `CATEGORY_DETAILS` (`audit.ts:28-53`, title "Agent-ready
  UI", weight 40). Update every manual copy:
  - `lib/shadscan-api/protocol.ts:1-8` (`HOSTED_AUDIT_CATEGORIES`; the test
    `test/shadscan-api/contracts-auth.test.ts:64` is order-sensitive);
  - `lib/copybook/cli.ts:57-64` (`CLI_CATEGORIES`; the test
    `test/shadscan-web/copybook-cli-flags.test.ts:93` is order-sensitive);
  - `app/scan/scan-loading.tsx:3-10`;
  - `app/scan/result-details.tsx:50-57` (compile-enforced);
  - `packages/cli/scripts/generate-rule-catalog.ts:57-63`
    (compile-enforced);
  - the arrays in `packages/cli/test/scan.test.ts:21-28`,
    `audit.test.ts:323-330` and `render-human.test.ts:87-110`;
  - the e2e test `test/e2e/docs-page.spec.ts:182`;
  - `test/shadscan-web/fixtures.ts:171,265-276`.
- **Prose and docs.** `action.yml:23-27`; `docs/cli-contract.md:101`;
  `docs/hosted-api.md:98`; `docs/mcp.md:78` (also fix its stale
  `rulesetVersion` at `:95`);
  `lib/shadscan-api/agent-instructions.ts:56`; `app/docs/page.tsx:317,375`;
  the README tables (`README.md:19,169,275-285`;
  `packages/cli/README.md:19,159,238-247`).
- **Headline.** Add `agentReady: { score: number; grade: Grade } | null` to
  the report. It's computed in `createAuditReport` from the `agent-ready`
  category with `getTotalScore`/`getGrade` (`audit.ts:1341-1342, 435`), and
  is `null` when the category doesn't apply. Surface it in:
  - `render-human.ts` (`renderScoreSummary` L118-147, `renderGradeBanner`
    L280-323): the banner shows the Agent-ready grade first, and the
    overall score as the second line. `grade-banner.ts` glyphs cover A–F
    and digits, so the "Agent-ready" label is rendered as text;
  - `render-agent-prompt.ts` (data object ~L68), through the Copybook
    definitions;
  - `audit.ts` `agentHandoff.goal` (~L1240-1265);
  - `mcp/tools.ts:209` and `mcp/contracts.ts:61`;
  - `action.yml` outputs (`:53-56`, adding `agent-ready-score` and
    `agent-ready-grade`) and the summary (`:82-96`);
  - `app/scan/scan-result.tsx:56`;
  - the `openapi.ts` required lists.
- **Handoff ordering.** `render-agent-prompt.ts` `sortWorkItems` gets a
  category-priority key so `agent-ready` items lead. Add `agent-ready`
  entries to `PRODUCT_DECISION_DETAILS` (`audit.ts:700`) for the
  heuristic rules, to `WORK_ITEM_GROUPS` (`audit.ts:735-784`), and to
  `getSuggestedSkills` (`audit.ts:1177-1202`). That last one suggests the
  upstream `ui-sdk` skill: "npx skills@latest add vercel-labs/ui --skill
  ui-sdk".
- **Counts.** `packages/cli/test/public-api.test.ts:10` and
  `packages/cli/scripts/smoke-package.mjs:376` are bumped in every rule
  slice.
- **As built in slice 5.** `isAgentReadyApplicable` (`audit.ts`) is true
  when `project.uiSdk.reactVersion` is set; extend it there if import
  detection (I4) should count too. `shouldRunRule` skips every
  `category: "agent-ready"` rule for other projects, so those rules never
  add not-applicable findings to their reports. `report.categories` and
  `scope.categories` list `agent-ready` only when it applies, was selected
  with `--category`, or has findings; every other category is always listed.
  `agentReady` is `getTotalScore` over the agent-ready entry alone, so it is
  null until a score-impacting (promoted) agent-ready rule applies. Work items
  in `agent-ready` sort first in both `createScopedWorkItems` and the
  handoff's `sortWorkItems` (`getCategoryPriority`). `WORK_ITEM_GROUPS` and
  `PRODUCT_DECISION_DETAILS` are keyed by finding id, so their agent-ready
  entries land with the rules (slices 7–10).

## Slices

Rule ids use these prefixes (full specs in `PLAN-ui-sdk-rules.md`):
- **F** is foundation;
- **AR** is agent-ready;
- **IX** is interaction;
- **AX** is accessibility;
- **PP** is production polish.

Infrastructure items are **I1–I5** above.

Every slice is one PR and passes `pnpm cli:test`, the CLI typecheck,
`pnpm check`, `pnpm lint`, `pnpm docs:check`, `pnpm ci:test-web`,
`pnpm ci:test-api` and `pnpm ci:typecheck` (CLI changes reach the hosted
worker). Plus its own "done when". Rule ids and specs are in
`PLAN-ui-sdk-rules.md`.

| # | Slice | Contents | Done when |
| --- | --- | --- | --- |
| 0 | Plan | This file and the rule spec | Merged |
| 1 | Detection and gating | I1, schema v10, the UI SDK fixture helpers (`createUiSdkFixture` next to `createRuleFixture` in `test/rule-fixture.ts`) | A UI SDK fixture gets no shadcn warning or `shadcn-config-present` fail; every non-UI SDK fixture report is byte-identical apart from `schemaVersion` |
| 2 | Manifest | I3 generator, overlay, zod loader, `docs:ui-sdk:check` in CI | All 55 React entries are present; a bump produces a readable diff; `--check` fails on a stale manifest |
| 3 | Library layer | I2 module matcher and adapters (shadcn behavior unchanged) | Anatomy tests unchanged; the matcher has unit tests per library |
| 4 | Project index | I4 with unit tests per fixture and a determinism test (two runs, both path styles, byte-equal) | Index output is stable and covers every fixture shape, including a monorepo primitives package |
| 5 | Category and headline | I5 plumbing, with no rules yet (`agent-ready` not applicable everywhere) | Every existing report is unchanged except the new `agentReady: null` field and schema 11; `--category agent-ready` works in the CLI, MCP, hosted API and Action |
| 6 | Foundation rules | F1–F3 | Spec fixtures pass |
| 7 | Agent-ready: names and reach | AR1–AR5, AR16 | Spec fixtures pass; the burn-in subset runs clean on `vercel-labs/ui` `examples/` |
| 8 | Agent-ready: bridge and permissions | AR6–AR13 | Spec fixtures pass; the PR includes a short security note (why `allow`, confirm, secret and hidden matter) |
| 9 | Composition, rendering, app state | IX1–IX6, AX1, PP1, PP2, AR15, AR17 | Spec fixtures pass |
| 10 | Primitives | AR14, IX7–IX13, AX2, PP3 | Spec fixtures pass, including the docs' rating and mute-button primitives as passing references |
| 11 | Existing rules learn UI SDK | Migrate the 17 library-assuming files to I2 semantic roles (details in the rule spec, "Existing rules") | Byte-identical for shadcn fixtures; UI SDK fixtures get correct results |
| 12 | Burn-in and promotion | Run the corpus (below), fix false positives, publish the report, then flip rules to scored | The promotion bar below is met |
| 13 | Rendered checks | `--check-ui` agent-readiness mode (rule spec, "Rendered checks") | e2e against an in-repo UI SDK fixture app |
| 14 | Presentation | Headline everywhere (I5 surfaces), `--fail-under-agent-ready` (D7), handoff section through Copybook with a Copybook eval on a seeded UI SDK fixture, site and README positioning, `docs/cli-contract.md` | Copybook eval passes; site e2e updated |
| 15 | Other frameworks (later) | `@ui-sdk/vue`, `svelte`, `solid`, `web` and `angular` share `@ui-sdk/core`, so primitive and bridge rules carry over; composition needs per-framework templates. Coordinate with #17 | Separate plan |

## Fixtures and burn-in

- **Unit fixtures.** Write them inline in each rule test with
  `createUiSdkFixture` (the repo convention: there's no per-rule fixture
  directory). Every rule gets at least one pass, one fail and one boundary
  case, plus a "not applicable without UI SDK" case.
- **Integration fixtures** (`packages/cli/test/fixtures/ui-sdk/`):
  - a Vite settings screen, modeled on the upstream `benchmarks/agent`
    task;
  - a Next App Router app with the bridge in a `"use client"` module;
  - a primitives package in a pnpm workspace;
  - a mixed shadcn and UI SDK app;
  - an out-of-range version.
- **Burn-in corpus** (pinned SHAs, listed in the slice 12 PR):
  - `vercel-labs/ui` `examples/`, `apps/playground` and `benchmarks/agent`;
  - 15 or more public repos importing `@ui-sdk/react`, found through GitHub
    code search (about 1.2k files on 2026-12-09).
- **Promotion bar**:
  - zero fails on the upstream examples unless each is a confirmed defect
    (offer upstream reports through the skill's bug process);
  - ≥95% precision on fails across the corpus, reviewed by hand;
  - byte-identical non-UI SDK reports.

## Risks

- **Beta churn.** The manifest and overlay carry the churn, not the rule
  code. D5 sends unknown versions to advisory, and a scheduled CI job
  (later) can flag new upstream releases.
- **Overlap with upstream checks.** TypeScript and UI SDK's development
  warnings (`__UI_SDK_STRICT__`) already catch much of a primitive's shape.
  The rules focus on what upstream says the types can't see: spreads,
  JavaScript, cross-file wiring, app-level naming, and bridge permissions.
  Findings cite the upstream warning when one exists.
- **Heuristic rules** (sensitive actions, secrets) stay advisory, and are
  candidates for `PRODUCT_DECISION_DETAILS` "decide" dispositions, until
  burn-in shows ≥95% precision.
- **Experimental APIs.** The `agent` key is marked experimental upstream.
  Rules that depend on it cite the version they were verified against and
  stay advisory if it changes shape.
- **Naming in output.** The handoff already says "agent" for the coding
  agent. User-facing text says "Agent-ready UI" and "agents using your app",
  never just "agent".
