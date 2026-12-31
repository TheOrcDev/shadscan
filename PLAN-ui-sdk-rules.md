# UI SDK rule specification

Companion to [`PLAN-ui-sdk.md`](PLAN-ui-sdk.md). It defines 38 rules,
changes to existing rules, and the rendered checks.

Verified against `@ui-sdk/react@0.1.0-beta.24` and `@ui-sdk/core@0.1.0-beta.24`
on 2026-12-09.

Sources are cited as:
- **[skill]** `@ui-sdk/core/skills/ui-sdk/SKILL.md` "Rules for every path";
- **[agent-ready]** `skills/ui-sdk/references/agent-ready.md`;
- **[create]** `references/create-component.md`;
- **[testing]** `references/testing.md`;
- **[docs:…]** a section of the shipped React docs.

## Conventions for every rule

- **Shape.** Each rule is a file in `packages/cli/src/rules/`, registered in
  `rules/default-rules.ts` (the array order is report order: put UI SDK
  rules first within each category). It uses `adapters: ["core"]` and the
  `rule-result.ts` helpers.
- **Applicability.** A rule returns `notApplicable("This project doesn't use
  UI SDK.")` unless `project.uiSdk` is set, or the UI SDK index (I4) found
  `@ui-sdk/react` imports. A rule whose subject is absent (no primitives, no
  bridge) returns `notApplicable` with a specific message.
  - **As built in slice 6.** Every UI SDK rule sets `requires: "ui-sdk"`
    on its `AuditRule`. `shouldRunRule` skips such rules (and every
    `agent-ready` rule) unless `isUiSdkProject` (`src/ui-sdk/applicability.ts`)
    is true, so other reports gain no finding (D6). The predicate is
    "declares `@ui-sdk/react`, directly or through a hoisting workspace
    root", the same one `agent-ready` uses. Import detection isn't part of
    it: the gate runs before any source is read. Each rule still returns
    `notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE)` when called directly.
- **Launch mode.** Every rule ships with `confidence: "low"`, which makes
  its fails advisories, until slice 12 promotes it. The "max" column is the
  score after promotion. Rules marked **unscored** keep `maxScore: 0`
  permanently.
  - **As built in slice 7.** `normalizeFinding` gives a low-confidence UI
    SDK rule (`requires: "ui-sdk"` or `category: "agent-ready"`)
    `impactsScore: false` on every status, passes included, so burn-in
    rules can't raise a UI SDK app's score either. Promotion to
    `confidence: "high"` makes them count.
- **As built in slice 7 (shared helpers).** `src/ui-sdk/control-names.ts`
  (`getUiSdkNamedControls`) resolves every control's name once, with
  `jsx-text.ts`, `name-sources.ts` and `root-roles.ts`; AR2 reports it and
  AR4 compares its static names (`label-collisions.ts`). `rows.ts` finds
  `.map` row callbacks, `react-files.ts` limits native elements to files
  that import `@ui-sdk/react` (not `@ui-sdk/solid` and friends),
  `overlay-checks.ts` holds AR5 and `link-placement.ts` AR16. The overlay
  gained `controlParts` (inner parts whose `aria-label` names the control)
  and `selfLabelledParts` (`ToastAction`). Deviations: AR1 also reads
  `.claude/CLAUDE.md`, `.cursor/rules` and `.github/copilot-instructions.md`;
  AR2 leaves Accordion to AR5 and checks `TabsList`; AR4 compares within one
  component only (no render-graph surfaces yet) and skips containers; AR5
  (c) checks only shared Tooltips, as the [agent-ready] quote says.
- **Uncertainty.** I4 boundaries (spreads, computed names, primitives from
  outside the scan, unresolved imports) produce `advisory(…)` that names the
  boundary, never a fail.
- **Evidence.** Each finding gives the file and line of the instance, and
  for cross-file rules a second evidence item at the definition (the
  primitive, bridge or part). Remediation is one sentence that names the
  exact change.
- **Tests.** One test file per rule (`packages/cli/test/ui-sdk-<id>.test.ts`)
  built with `createUiSdkFixture`. The minimum is pass, fail, boundary
  advisory, and not-applicable without UI SDK, plus the extra cases listed
  per rule.

## Summary

| Id | Rule | Category | Sev. | Max |
| --- | --- | --- | --- | --- |
| F1 | `ui-sdk-packages-aligned` | foundation | error | 3 |
| F2 | `ui-sdk-public-entries-only` | foundation | error | 2 |
| F3 | `ui-sdk-layer-css-imported` | foundation | warning | 2 |
| AR1 | `ui-sdk-agent-context-present` | agent-ready | warning | 2 |
| AR2 | `ui-sdk-controls-named` | agent-ready | error | 5 |
| AR3 | `ui-sdk-controls-are-parts` | agent-ready | warning | 4 |
| AR4 | `ui-sdk-labels-unambiguous` | agent-ready | warning | 3 |
| AR5 | `ui-sdk-overlays-addressable` | agent-ready | warning | 2 |
| AR6 | `ui-sdk-bridge-setup` | agent-ready | error | 2 |
| AR7 | `ui-sdk-bridge-not-global` | agent-ready | error | 4 |
| AR8 | `ui-sdk-allow-checks-confirm` | agent-ready | error | 5 |
| AR9 | `ui-sdk-webmcp-safe` | agent-ready | error | 3 |
| AR10 | `ui-sdk-sensitive-actions-confirmed` | agent-ready | warning | 3 |
| AR11 | `ui-sdk-confirm-placed` | agent-ready | warning | 2 |
| AR12 | `ui-sdk-secrets-marked` | agent-ready | warning | 2 |
| AR13 | `ui-sdk-agent-marks-valid` | agent-ready | error | 1 |
| AR14 | `ui-sdk-primitive-agent-key` | agent-ready | warning | 3 |
| AR15 | `ui-sdk-state-via-change-callbacks` | agent-ready | warning | 3 |
| AR16 | `ui-sdk-links-pressable` | agent-ready | info | 1 |
| AR17 | `ui-sdk-agent-test-present` | agent-ready | info | 2 |
| IX1 | `ui-sdk-parts-composed` | interaction | error | 3 |
| IX2 | `ui-sdk-render-not-as` | interaction | error | 1 |
| IX3 | `ui-sdk-render-forwards-props` | interaction | error | 2 |
| IX4 | `ui-sdk-managed-attrs-preserved` | interaction | warning | 2 |
| IX5 | `ui-sdk-controlled-state-consistent` | interaction | warning | 2 |
| IX6 | `ui-sdk-no-hand-rolled-patterns` | interaction | warning | 3 |
| IX7 | `ui-sdk-primitive-roles-on-slots` | interaction | error | 2 |
| IX8 | `ui-sdk-primitive-attrs-pure` | interaction | error | 2 |
| IX9 | `ui-sdk-primitive-cleans-up` | interaction | warning | 2 |
| IX10 | `ui-sdk-primitive-sync-controlled` | interaction | error | 2 |
| IX11 | `ui-sdk-primitive-element-fits` | interaction | warning | 2 |
| IX12 | `ui-sdk-primitive-named` | interaction | warning | 1 |
| IX13 | `ui-sdk-primitive-uses-behaviors` | interaction | info | 0 (unscored) |
| AX1 | `ui-sdk-stateful-children-keep-name` | accessibility | warning | 1 |
| AX2 | `ui-sdk-focusable-uses-aria-disabled` | accessibility | info | 0 (unscored) |
| PP1 | `ui-sdk-style-from-state` | production-polish | warning | 2 |
| PP2 | `ui-sdk-lists-keyed-by-value` | production-polish | warning | 1 |
| PP3 | `ui-sdk-primitive-tested` | production-polish | info | 1 |

The agent-ready raw max is 47 points, weighted to 40.

---

## Foundation

### F1 `ui-sdk-packages-aligned`
- **Source.** [docs:installation] "`@ui-sdk/core` provides their behavior
  and is a peer dependency. Install both so the components and any helpers
  you use share one copy." It requires React 19 and `@types/react`
  ≥ 19.2.10.
- **Detect.** From `project.dependencies` and `project.versions`:
  - `@ui-sdk/react` and `@ui-sdk/core` are both declared;
  - their versions are identical (beta: exact match);
  - `react` and `react-dom` are 19 or newer;
  - when TypeScript is used (`tsconfig` present), `@types/react` is at
    least 19.2.10.

  Use the declared ranges; the lockfile is a later refinement.
- **Fail when** core is missing, the versions differ, or React is below 19.
- **Advisory when** a range can't be compared (e.g. `workspace:*`,
  `latest`), or when the version falls outside the manifest's supported
  range (D5). The advisory reports both.
- **Remediation.** "Install `@ui-sdk/core@<react version>` next to
  `@ui-sdk/react`."
- **Extra tests.** A `^` vs exact mismatch; a monorepo where core is
  hoisted to the root (pass).

### F2 `ui-sdk-public-entries-only`
- **Source.** [skill] "Import from entries … not from a package root. Never
  import `@ui-sdk/core/internal/*`." [create] "A type you can see only under
  `dist/foundation/…` … isn't public."
- **Detect.** In the I4 imports, flag any specifier that isn't in the
  manifest's `entries` for `@ui-sdk/react` or `@ui-sdk/core`. That covers
  the root `@ui-sdk/react`, `@ui-sdk/core/internal/*`, `…/dist/*`, and
  unknown entries.
- **Fail** on each offending import.
- **Remediation** names the public entry when it can map the path (e.g.
  `@ui-sdk/react/dist/components/select/...` → `@ui-sdk/react/select`).

### F3 `ui-sdk-layer-css-imported`
- **Source.** [skill] "Put `@import "@ui-sdk/core/layer.css";` at the top of
  the global stylesheet, above `@import "tailwindcss"` if there is one."
- **Applies when** UI SDK components are rendered (I4 has part instances).
- **Detect.** Use the global stylesheet from discovery (`paths.tailwindCss`,
  or the stylesheet imported by the root layout or entry), and accept an
  import of `@ui-sdk/core/layer.css` from the entry JS as well.
- **Fail** when it's missing.
- **Advisory** when it comes after `@import "tailwindcss"`, or when no
  global stylesheet is found.
- **Extra tests.** `web.css` users (they import `@ui-sdk/core/web.css`,
  which should also satisfy the rule; verify in the manifest bump); a CSS
  Modules-only project (advisory).

## Agent-ready UI

### AR1 `ui-sdk-agent-context-present`
- **Source.** [docs:llms.txt Quick Start] "Add a note to AGENTS.md … read
  `node_modules/@ui-sdk/react/docs/llms.txt` … If you support skills, run:
  `npx skills@latest add vercel-labs/ui --skill ui-sdk`".
- **Detect.** Pass when either:
  - `AGENTS.md` or `CLAUDE.md` (root, or a package root) mentions
    `@ui-sdk/react/docs/llms.txt`; or
  - the `ui-sdk` skill is installed: an entry in `skills-lock.json`, or
    `.agents/skills/ui-sdk/SKILL.md` or `.claude/skills/ui-sdk/SKILL.md`.

  These files aren't in `SOURCE_PATTERNS` (`rules/source-files.ts:26-44`),
  so use `fileExists`/`findFiles`.
- **Fail** otherwise.
- **Advisory** when `AGENTS.md` mentions UI SDK but points somewhere else
  (an online URL instead of the version-matched package docs).
- **Remediation** gives the exact two lines from the upstream Quick Start.

### AR2 `ui-sdk-controls-named`
- **Source.** [skill] "Name every control. Use the component's label part
  (`FieldLabel`, `SelectLabel`, `DialogTitle`), or `aria-label` when there's
  no visible text. People using screen readers and agents both find
  controls by name." [agent-ready §1] "The bridge's `label` is the
  accessible name."
- **Applies to** every I4 part instance whose manifest component is
  interactive or a naming root: Input, Textarea, Select, Combobox,
  Checkbox, Switch, Slider, NumberInput, Toggle, Button,
  DialogContent/AlertDialogContent/DrawerContent, Tabs, Accordion, Rating,
  and `createParts` roots.
- **Detect** a name from any of:
  - (a) `aria-label`/`aria-labelledby`;
  - (b) the overlay's label part for the component, present in the
    component's subtree (FieldLabel in an enclosing `Field`, SelectLabel,
    DialogTitle);
  - (c) visible static text, for components the overlay marks as named by
    text (Button, items, tabs), using `getAccessibleTextState`.
- **Fail** when none applies and no spread could supply one.
- **Advisory** when the name is dynamic and unresolvable, or a spread could
  supply it (`mayReceiveJsxAttributeFromSpread`).
- **Extra cases.**
  - Icon-only `Button` (fail).
  - `aria-label` on a `SelectItem` with no text (fail: "aria-label on an
    item is ignored").
  - Input inside `Field` with `FieldLabel` (pass).
  - A `createParts` group root without `aria-label` (fail, citing "a group
    doesn't take its name from the text inside it").
- **Interplay.** Supersedes `forms-have-labels` and
  `icon-buttons-have-labels` for UI SDK parts: those skip UI SDK instances
  after slice 11, so nothing is double-reported.

### AR3 `ui-sdk-controls-are-parts`
- **Source.** [agent-ready §2] "`snapshot()` lists only ui-sdk components.
  These are invisible, so an agent can't fill or press them: a plain
  `<button>` … a bare `<input>`, `<textarea>` or `<select>`, and
  `FieldControl`."
- **Applies to** files that render UI SDK parts, and components they mount
  (render-graph mounted set).
- **Detect.** Native `button`, `input` (except `type="hidden"`),
  `textarea` and `select` elements. Also `FieldControl` used as the
  control (not inside an `Input` or `Textarea` part) and not wrapped in a
  UI SDK part through `render`. Skip native elements passed as the `render`
  element of a UI SDK part (`<Button render={<button/>}>` is fine).
- **Fail** with the count, listing the first 5 instances.
- **Advisory** when the file also contains `data-agent-hidden` around the
  elements, which is deliberate.
- **Remediation.** "Use `Button` from `@ui-sdk/react/button` (or `Input`,
  `Textarea` or `Select` inside a `Field`)."

### AR4 `ui-sdk-labels-unambiguous`
- **Source.** [docs:agents Change a Value] "If a label is ambiguous, the
  bridge returns an error with the matches." [agent-ready §1] "A label
  matches every label that holds its words, and an exact match doesn't win
  … 'Tip' and 'Custom tip' collide."
- **Detect.**
  - Collect the static names from AR2 for part instances that render
    together: the same file's JSX tree, plus components mounted under the
    same route surface (render graph).
  - Normalize them: lowercase, strip accents, split into words.
  - Flag a pair where one name's word set is a subset of the other's (that
    includes equal names).
  - Names inside `DialogContent` are compared with the page too ("the bridge
    still sees the page behind an open modal").
  - Ignore parts the overlay marks as belonging to their component's entry
    (password Show toggle, number-input steppers).
- **Fail** on each colliding pair.
- **Advisory** when collisions come from `.map` rows with a dynamic suffix
  (likely distinguishable by row text).
- **Extra cases.**
  - "Tip" vs "Custom tip" (fail).
  - "Delete" trigger vs "Delete forever" confirm (fine; AR11 covers the
    press-text overlap).
  - Two "Name" fields in two sections with distinct ancestor labels
    (advisory).

### AR5 `ui-sdk-overlays-addressable`
- **Source.** [agent-ready §1]:
  - "A Dialog with several triggers has no name while it's closed: put
    `keepMounted` on its content."
  - "A Menu can't take a name of its own, so don't share one Menu between
    rows … give each row its own Menu, with a trigger named for its row."
  - "Give a shared Tooltip its own `aria-label`, an Avatar `role="img"` with
    `aria-label`, and an Accordion with more than one section `aria-label`
    on its root."
- **Detect.**
  - (a) A `Dialog` with more than one `DialogTrigger` and no `keepMounted`
    on `DialogContent`.
  - (b) A single `Menu` instance rendered once outside a `.map` while its
    triggers or items reference row data (heuristic, so advisory). Or a
    `MenuTrigger` inside a `.map` whose name is static (identical for every
    row), which fails.
  - (c) A `Tooltip` without `aria-label`.
  - (d) An `Avatar` without `role="img"` + `aria-label` (unless
    `aria-hidden="true"`).
  - (e) An `Accordion` with ≥2 static `AccordionItem`s and no root
    `aria-label`.
- **Fail** for (a), (c), (d), (e) and the static-name case of (b).
- **Advisory** for the heuristic case of (b).

### AR6 `ui-sdk-bridge-setup`
- **Source.** [agent-ready] "Create the bridge once, in the browser, from
  the same package as the components … In Next.js and other server
  rendering setups, create the bridge in client code only, like a
  `"use client"` module." [docs:agents Guide] "Import `agent.ts` before
  rendering the app."
- **Applies when** I4 has `createAgent` sites.
- **Detect.**
  - (a) `createAgent` is imported from `@ui-sdk/react/agent` in a React
    app; any other framework's `…/agent` entry fails.
  - (b) Exactly one call site in application code; test files are
    excluded.
  - (c) The call is at module scope, not inside a component or hook body
    (that would create one bridge per render).
  - (d) In Next App Router, Pages Router or TanStack Start (server-rendering
    adapters), the module is `"use client"`, or is imported only from client
    modules.
  - (e) For Vite or CSR, the bridge module is imported by the entry
    (`paths.viteEntry`) before `createRoot(...).render`. If not, advisory:
    the bridge still registers components created later, so it works,
    just later.
- **Fail** for (a)–(d). **Advisory** for (e).

### AR7 `ui-sdk-bridge-not-global`
- **Source.** [docs:agents Guide] uses `Object.assign(window, { agent })` "in
  the console". Shipped to production, any script or browser extension on
  the page can call `snapshot`, `act` and `query`.
- **Detect.** `Object.assign(window | globalThis, { agent | <bridge
  binding> })`, `window.<x> = <bridge binding>`, or `globalThis.<x> =
  <bridge>`, where the binding resolves to a `createAgent` result.
- **Pass** when the statement is guarded by `import.meta.env.DEV`,
  `process.env.NODE_ENV !== "production"` / `=== "development"`, or sits in a
  module only imported under such a guard.
- **Fail** otherwise.
- **Remediation.** "Wrap the assignment in `if (import.meta.env.DEV)` (or
  your framework's development check)."
- **Extra tests.** A guarded ternary; a dynamic `import()` behind a DEV
  check (pass); the docs' unguarded snippet (fail).

### AR8 `ui-sdk-allow-checks-confirm`
- **Source.** [docs:agents Permissions] "An `allow` that returns `true`
  without reading `step.confirm` answers yes for the person. Check it in
  every `allow` you write, including the one you pass to `registerTools`."
- **Applies when** the app renders any `data-agent-confirm` mark (I4), or
  creates a bridge. Without `allow`, marked steps fail safely ("Needs a
  person"), which passes.
- **Detect** for each `allow` function (on `createAgent` and
  `registerTools`):
  - resolve its body: an inline arrow or function, or a local or imported
    function through `resolveProjectModulePath`;
  - pass if every code path that can return truthy reads `confirm` from the
    step (`step.confirm`, a destructured `{ confirm }`, or an argument
    passed to a function that reads it) **before** returning;
  - fail if it returns literal `true` unconditionally, or returns a value
    computed without reading `confirm` while marks exist.
- **Special case.** `registerTools(agent, { allow: () => true })` passes
  **only if** the bridge's own `allow` reads `confirm` (the upstream
  "ask the person in one place" guidance).
- **Advisory** when the function can't be resolved, or delegates to an
  unknown callee.
- **Extra tests.**
  - The upstream example `(step, { signal }) => step.confirm ?
    askThePerson(step.confirm, { signal }) : true` (pass).
  - `() => true` with marks present (fail).
  - `({ action }) => action !== "press"` (fail, since it ignores confirm).
  - The double-ask pattern (pass).

### AR9 `ui-sdk-webmcp-safe`
- **Source.** [agent-ready] "`const unregister = registerTools(agent, {
  allow })` … `allow` is required here, since you didn't write that agent."
  [docs:agents WebMCP] "Remove the Tools."
- **Applies when** I4 has `registerTools` sites.
- **Detect.**
  - (a) An `allow` option is present.
  - (b) The returned unregister function is kept and called on teardown:
    in a `useEffect` cleanup, or `context.onDestroy`, or `registerTools` is
    called at module scope once.
  - (c) `registerTools` isn't called inside a component body without an
    effect.
  - (d) The first argument resolves to the module's single bridge.
- **Fail** for missing `allow` (a) or a per-render registration (c).
- **Advisory** for a missing unregister on a non-module-scope call (b).
- (AR8 separately checks what `allow` does.)

### AR10 `ui-sdk-sensitive-actions-confirmed`
- **Source.** [agent-ready §4] "`data-agent-confirm="<what it does>"` on
  anything an agent must not do alone, like delete, pay or send."
- **Detect.**
  - Look at UI SDK `Button`, `MenuItem` and `AlertDialogClose`
    (`value="confirm"`) instances, and forms.
  - Flag those whose static name or `onClick`/`onPress` callee name matches
    a sensitive-verb lexicon: delete, remove, destroy, pay, purchase, buy,
    charge, checkout, send, publish, deploy, transfer, withdraw, invite,
    revoke, reset, archive, subscribe, cancel subscription.
  - The lexicon lives in a data file with tests; add i18n later.
- **Pass** when the instance or an ancestor carries `data-agent-confirm`,
  or the bridge's `allow` gates by label or action and covers it (best
  effort).
- **Advisory only until burn-in** (heuristic), with a
  `PRODUCT_DECISION_DETAILS` entry so the handoff asks rather than edits.
- **Remediation** suggests a sentence built from the name: "Deletes
  <name>".

### AR11 `ui-sdk-confirm-placed`
- **Source.** [agent-ready §4] "For a confirm dialog, put it on the button
  that confirms, `<AlertDialogClose value="confirm">`, not on the trigger
  (opening the dialog is harmless) or the content (that gates Cancel too).
  Give that button text that isn't part of the trigger's."
- **Detect** within one `AlertDialog`:
  - (a) `data-agent-confirm` on `AlertDialogTrigger` or
    `AlertDialogContent` (fail);
  - (b) a confirming `AlertDialogClose` (`value="confirm"`) without a mark
    while the trigger or content has one (fail, same fix);
  - (c) the confirm button's static text is a word-subset of the trigger's
    (e.g. trigger "Delete project", confirm "Delete") (fail);
  - (d) a `data-agent-confirm` value that's empty, `"true"`, or a single
    word (advisory: "write the sentence for the person who'll be asked").
- **Extra tests.** The upstream "Delete project" / "Delete forever" pair
  (pass).

### AR12 `ui-sdk-secrets-marked`
- **Source.** [docs:agents Permissions] "`data-agent-secret` … The agent can
  still type into it … Password, card and one-time-code fields are treated
  as secret without a mark." [agent-ready §4].
- **Detect.** Look at Input, Textarea and NumberInput instances whose name,
  `autoComplete`, `name` or `id` matches a sensitive-field lexicon: tax ID,
  SSN, national ID, passport, IBAN, account number, routing, API key,
  secret, token, recovery code, PIN, date of birth. Exclude the overlay's
  auto-secret components and `type="password"`.
- **Pass** when the instance, its `Field`, or an ancestor has
  `data-agent-secret` or `data-agent-hidden`.
- **Advisory only until burn-in** (heuristic). The remediation explains the
  difference between secret (the agent may fill it) and hidden (the agent
  can't see it).

### AR13 `ui-sdk-agent-marks-valid`
- **Source.** [docs:agents Permissions] "In development, a misspelled mark
  such as `data-agent-confim` logs a warning with the name it meant." The
  only marks are `data-agent-confirm`, `data-agent-hidden` and
  `data-agent-secret` [agent-ready §4: "Three attributes, and only these
  three"].
- **Detect.** Any `data-agent-*` attribute (JSX and HTML templates) that
  isn't one of the three. Suggest the closest one by edit distance.
- **Fail** on each. Also fail a `data-agent-hidden` or `data-agent-secret`
  whose value is `"false"`, `false` or a conditional that can be false.
  React renders `data-*` booleans as strings, so `data-agent-hidden={false}`
  still produces the attribute and still hides the region. The remediation
  is to omit the attribute conditionally:
  `{...(hide ? { "data-agent-hidden": "" } : {})}`.
- **Extra tests.** `data-agent-confim` (fail, suggests confirm);
  `data-agent-hidden={false}` (fail); a conditional spread (pass).

### AR14 `ui-sdk-primitive-agent-key`
- **Source.** [agent-ready §5] "Every `definePrimitive` ends with an
  `agent` key." [docs:agents The Agent Key] "If `actions` names a method
  your API doesn't have, development builds warn … Without the key, the
  bridge guesses from method names: `set` followed by a capital letter …
  and verbs like `open`, `toggle` or `clear`." [create] "Keep it after
  `slots`." [docs:core] "Put it after `api`."
- **Applies to** each I4 primitive in app source.
- **Detect.**
  - (a) An `agent` key is present.
  - (b) Every `agent.actions` entry is a method name in `api` (a boundary
    advisory when `api` isn't an object literal).
  - (c) `agent` appears after `api` (and after `slots`) in the object
    literal.
  - (d) When `agent` is absent, list the `api` methods the bridge would
    **not** guess (anything not matching `/^set[A-Z]/` or
    open/close/toggle/clear) that change state (they call `change(...)`,
    `createChange`, or `store.set`).
- **Fail** for (b), and for (a) when (d) finds methods the bridge would
  miss.
- **Advisory** for (a) alone (every method is guessable) and for (c).
- **Extra tests.** The upstream rating (`rate`): without the key it fails,
  with it it passes. A mute-button with only `toggle`: without the key it's
  advisory.

### AR15 `ui-sdk-state-via-change-callbacks`
- **Source.** [agent-ready §3]:
  - "Agent changes call the component's API, not keyboard or pointer
    handlers, so checks in `onKeyDown` or `onClick` never see them."
  - "What a popup shows comes from its `payload` or app state, not a
    trigger's `onClick`: an agent can open it with `setOpen`, which runs no
    click."
  - "`minLength` doesn't stop a value an agent sets … Use `pattern` or your
    own validation."
- **Detect.**
  - (a) A UI SDK value component (Input, Select, Slider, NumberInput,
    Checkbox, Switch…) whose `onKeyDown`, `onClick` or `onChange` handler
    contains validation logic: early return, `preventDefault`, or setting
    an error state. Fail when it has no `on*Change` that applies the same
    guard.
  - (b) A popup trigger (DialogTrigger, PopoverTrigger, MenuTrigger) whose
    `onClick` calls a state setter, while the same state is read inside the
    popup's content. Fail: "an agent opening it with setOpen won't run
    this".
  - (c) A UI SDK `Input` or `Textarea` relying only on `minLength` (no
    `pattern` and no validation in the change callback or submit). This is
    advisory.

### AR16 `ui-sdk-links-pressable`
- **Source.** [docs:agents Read the Page] "A plain `<a href>` or a router
  link isn't one, so the agent can't find or press it. Render a link the
  agent should follow through a `Button`."
- **Applies when** a bridge exists.
- **Detect.** In files that render UI SDK parts: count `a href` and
  framework `Link` (next/link, react-router, TanStack) elements that sit
  inside application navigation (`nav`, NavigationMenu, Toolbar,
  Pagination) or are primary calls to action (inside a Card or Dialog
  footer).
- **Info finding only.** The ratio of pressable links to all links, with a
  remediation example: `<Button render={<Link href="/settings" />}>Settings</Button>`.
- Scored low (1); never fails because of links in prose or footers.

### AR17 `ui-sdk-agent-test-present`
- **Source.** [agent-ready Prove it with a test] "Write this test for every
  interface you build … `agent.snapshot()` … expect(entry.label…)."
- **Applies when** UI SDK parts are rendered.
- **Detect.** A test file (`*.test.*`, `*.spec.*`, `__tests__`) that imports
  `createAgent` from `@ui-sdk/react/agent` and calls `.snapshot()` (and
  ideally `.act(`).
- **Pass** when found.
- **Advisory** when the agent test exists but filters entries out of the
  label check: a `.filter(` on `label` before the expect ("Don't filter
  entries out of the label check").
- **Fail** (info severity) when there's no agent test.

## Interaction

### IX1 `ui-sdk-parts-composed`
- **Source.** [skill] "One shape everywhere. A root and its parts, nested
  as the component page's Composition shows." Each [docs:components/<x>.md]
  has a `## Composition` tree.
- **Detect.** For each I4 part instance, its nearest UI SDK ancestor chain
  must contain the manifest parent for that part. For example,
  `DialogTitle` needs `DialogContent` within `Dialog`, `SelectItem` needs
  `SelectContent`, and `TabsTab` needs `TabsList`. Parts "find their root
  through React context. You can put your own components … between them",
  so non-UI SDK elements in between are allowed.
- **Cross-component.** When a part's ancestor is a local component (a
  wrapper), follow the render graph to the components that render it.
  Unresolvable means advisory.
- **Fail** for an orphan part (e.g. `SelectItem` outside any `Select`) or
  a part under the wrong parent.

### IX2 `ui-sdk-render-not-as`
- **Source.** [skill] "Change a part's element with `render`, never an `as`
  prop."
- **Detect.** An `as` attribute on any UI SDK part instance.
- **Fail.** The remediation shows the `render={<a href=… />}` equivalent.

### IX3 `ui-sdk-render-forwards-props`
- **Source.** [docs:parts-and-composition] "The part passes its attributes,
  handlers, and ref to the element. A custom component used here needs to
  forward those props and the ref to its DOM element … If you use a render
  function, forward the supplied props to its element."
- **Detect.**
  - (a) `render={<Local …/>}` where `Local` resolves to a component whose
    root DOM element doesn't receive a spread of its props parameter, or
    which doesn't accept `ref` (React 19: a `ref` in its props, or spread).
  - (b) `render={(props, state) => <el …/>}` where the returned element
    doesn't spread `props`.
- **Fail** for (a) and (b).
- **Advisory** when `Local` can't be resolved (outside the scan or
  dynamic).

### IX4 `ui-sdk-managed-attrs-preserved`
- **Source.** [docs:parts-and-composition] "Roles, `tabindex`, references
  like `aria-controls` and `aria-describedby`, state attributes and
  `data-slot` stay the part's, since its behavior reads them … Props on the
  element passed to `render` can override them, so leave the managed
  attributes intact."
- **Detect.** On a part instance, or on its `render` element: an explicit
  `role`, `tabIndex`, `aria-controls`, `aria-describedby`,
  `aria-expanded/selected/checked/pressed`, `data-slot`, or `data-<state>`
  from the manifest's data attributes.
- **Fail** for overrides on the `render` element (they win).
- **Advisory** for overrides directly on the part (the part's value wins,
  so it's dead code).

### IX5 `ui-sdk-controlled-state-consistent`
- **Source.** [skill] "Default or controlled. `defaultValue` to start, or
  `value` with `onValueChange(value, details)` to control it." [docs:core
  API Reference `controlled`] "Development builds warn when one starts with
  both `<key>` and `default<Key>`."
- **Detect** on part instances, using the manifest's or primitive's
  controlled keys (`value`, `open`, `checked`, and primitive `controlled`):
  - (a) both `<key>` and `default<Key>` (fail);
  - (b) `<key>` without `on<Key>Change` and without `readOnly`/`disabled`
    (fail: a controlled component that can't change);
  - (c) `<key>={undefined}` possible at runtime, from an `x?.y` expression
    (advisory).

### IX6 `ui-sdk-no-hand-rolled-patterns`
- **Source.** [skill] "Don't hand-roll what we ship. Before you write any
  `role=` attribute, look for the component … A `div` with
  `role="listbox"`, `"menu"`, `"dialog"`, `"tablist"`, `"separator"`,
  `"switch"`, `"slider"`, `"radiogroup"`, `"toolbar"` or `"tree"` next to
  an installed ui-sdk package is almost always a bug."
- **Detect.** A JSX intrinsic element with a static `role` in that list.
  Exclude `createParts` or `definePrimitive` slots (those are how you build
  your own) and elements inside a UI SDK part's `render`.
- **Fail.** The remediation names the matching entry (listbox → `listbox`,
  menu → `menu`, dialog → `dialog`, tablist → `tabs`, separator →
  `separator`, switch → `switch`, slider → `slider`, radiogroup → `radio`,
  toolbar → `toolbar`, tree → `tree`).
- **Interplay.** This supersedes `keyboard-navigation-works` for these
  elements in UI SDK apps.

### IX7 `ui-sdk-primitive-roles-on-slots`
- **Source.** [docs:core Roles, Focus and Keys] "Declare each part's role on
  its slot, not in `attrs` … Never put `role` in `attrs`." "Development
  builds warn about anything the types can't see, like a spread slot or
  JavaScript."
- **Detect** in each primitive slot's `attrs` function:
  - (a) a returned object literal with a `role` key, or a spread whose
    source has `role`;
  - (b) a slot with an activating role (`button`, `option`, `tab`,
    `menuitem`, …) and no `press`, or a slot with keys but no `on.keydown`.
    This only matters in **JavaScript** files or untyped slots, where the
    types can't enforce it (`.js`/`.jsx`, or `slot(` called through `any`).
- **Fail** for (a) and (b).

### IX8 `ui-sdk-primitive-attrs-pure`
- **Source.** [docs:core] "Keep `attrs` and slot `state` pure: they also run
  on the server. Read from state and the part's props; do DOM work in
  `bind`." [docs:core API Reference] "`attrs` … Pure. Runs on the server and
  on every render. Never reads live state."
- **Detect** inside `attrs`, slot `state`, `present` and `sync`:
  - references to `window`, `document`, `navigator`, `localStorage`,
    `matchMedia`, `getComputedStyle` or `HTMLElement`;
  - calls to `Date.now()`, `new Date()` without arguments, or
    `Math.random()`;
  - mutation of captured variables, or `context.store.set`.
- **Advisory** for reading a `live` state key in `attrs` (it's `undefined`
  there).
- **Fail** for the rest.

### IX9 `ui-sdk-primitive-cleans-up`
- **Source.** [docs:core Working with the Element] "Use `bind` for work that
  needs an element … Return a cleanup function." "Work shared by all parts
  belongs in `api`. Use `context.onDestroy` to clean it up."
- **Detect.**
  - (a) A `bind`/`connect` that calls `addEventListener`, `new
    ResizeObserver`, `MutationObserver`, `IntersectionObserver`,
    `setInterval` or `setTimeout` but doesn't return a function that
    removes or disconnects or clears them.
  - (b) An `api` that starts `setTimeout`/`setInterval` or subscribes, with
    no `context.onDestroy(...)` clearing them.
- **Fail** for (a). **Advisory** for (b) (a short-lived timeout may be
  fine).

### IX10 `ui-sdk-primitive-sync-controlled`
- **Source.** [create] "`sync` maps controlled options onto state, or
  they're silently ignored. Copy any option a part renders into state."
- **Detect.** A primitive whose `controlled` keys, or whose `options` schema
  keys used as `<key>`/`default<Key>`, exist in state but have no `sync`
  function. Also a `sync` that doesn't map a controlled key.
- **Fail.**
- **Extra tests.** The upstream rating with `controlled: ["value"]` and no
  `sync` (fail).

### IX11 `ui-sdk-primitive-element-fits`
- **Source.**
  - [docs:core] "`focus` … `"native"` … Development builds check the bound
    element can take focus that way, like a `"native"` part that renders a
    `<div>`."
  - [create] "`press` hears only clicks on parts that aren't buttons. For a
    `div` or `td` part, handle Space and Enter in `on.keydown`."
  - [create] "Never bind a slot of yours to an element one of ours already
    binds."
- **Detect** using the `createParts` slot→tag map plus the primitive's slot
  definitions:
  - (a) `focus: "native"` mapped to a non-focusable tag (`div`, `span`,
    `li`, `td`) (fail);
  - (b) a slot with `press` mapped to a non-button tag without an
    `on.keydown` handling `" "`/`"Enter"` (fail);
  - (c) a slot rendered through `render` onto a UI SDK part's element
    (advisory).

### IX12 `ui-sdk-primitive-named`
- **Source.** [docs:core Naming] "A primitive's `name` prefixes each part's
  `data-slot` … Kebab case."
- **Detect.** `name` isn't kebab case, or two primitives in the project
  share a `name` (styling and devtools collide), or a name collides with a
  shipped component's `data-slot` prefix from the manifest (e.g. `dialog`).
- **Fail** for duplicates and shipped collisions. **Advisory** for
  non-kebab case.

### IX13 `ui-sdk-primitive-uses-behaviors` (unscored)
- **Source.** [create] "If one covers part of what you're building, compose
  it rather than rewriting its behavior." The behaviors table in
  [docs:core All Behaviors].
- **Detect.** A primitive slot `on.keydown` that switches on
  `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`/`Home`/`End` and moves
  focus by index or `element.focus()`, while no
  `createRovingFocus`/`createGridFocus`/`createListbox` is used in `api`.
  Also typeahead by hand (a buffer of `event.key` plus a timer) without
  `createTypeahead`.
- **Info only.** The finding names the behavior to use.

## Accessibility

### AX1 `ui-sdk-stateful-children-keep-name`
- **Source.** [docs:parts-and-composition Read the State] "Keep the
  accessible name stable when the content changes. Here, `aria-label="Mute"`
  names the toggle and `aria-pressed` reports its state."
- **Detect.** A part instance whose `children` is a function returning
  different static strings by state (`(state) => state.pressed ? "Mute on" :
  "Mute off"`), with no `aria-label`/`aria-labelledby`.
- **Fail.** The remediation is to add a stable `aria-label`.

### AX2 `ui-sdk-focusable-uses-aria-disabled` (unscored)
- **Source.** [create] "A button that can't act right now should be
  `aria-disabled`, not `disabled`, if it may hold focus at the time.
  `disabled` drops focus to the page."
- **Detect.** In primitive slot `attrs`, `disabled` derived from state on a
  focusable slot (`focus` set). At call sites, `disabled={pending}` on UI SDK
  `Button` inside forms where the same button triggers the pending state
  (focus is lost on submit).
- **Info only.**

## Production polish

### PP1 `ui-sdk-style-from-state`
- **Source.** [skill] "Style from state. Target `data-slot` and state
  attributes like `data-open` or `data-pressed` … Never inline styles for
  state, and never generated ids." [create] "Expose state as ARIA and
  `data-*` attributes, never inline styles."
- **Detect.**
  - (a) A `style={…}` on a part, or in a `render` function, whose values
    depend on the `state` argument or on a state-callback value.
  - (b) A primitive `attrs` or `bind` that writes `style` for state
    (`el.style.*` for non-measurement purposes; measurement like `height`
    from `scrollHeight` is allowed, per the docs' textarea example).
  - (c) CSS or Tailwind selectors targeting generated ids (`#\:r`, `#«r`,
    `[id^=":r"]`) in project stylesheets.
- **Fail** for (a) and (c). **Advisory** for (b).

### PP2 `ui-sdk-lists-keyed-by-value`
- **Source.** [skill] "Key lists by value or id, never by index." [create]
  "Key collection parts by a string `value` or `id` prop, never an index."
- **Detect.** `.map((item, index) => <UiSdkPart key={index} …>)` for
  collection parts (items, options, tabs, panels, rows, slots of
  `createParts` with `key` props). Also a `value={String(index)}` on
  collection parts.
- **Fail.**

### PP3 `ui-sdk-primitive-tested`
- **Source.** [testing] For a primitive: "`mount` with `keys` … then
  `checkPattern`, `checkServer` and `checkDirection`" and "`src/test/setup.ts`
  holds … strict mode: `globalThis.__UI_SDK_STRICT__ = true`".
- **Applies to** each app-source primitive.
- **Detect.**
  - (a) A test file imports the primitive (or its parts) and
    `@ui-sdk/core/testing` (`mount`, `checkPattern`, `checkServer`,
    `checkDirection`).
  - (b) The test setup (vitest `setupFiles`, or jest `setupFiles` /
    `setupFilesAfterEnv`) sets `__UI_SDK_STRICT__ = true`.
- **Pass** when both hold. **Advisory** when (a) holds but (b) doesn't.
  **Fail** (info severity) when neither does.

---

## Existing rules (slice 11)

Through the I2 library layer. Shadcn fixtures must stay byte-identical.

| Rule / file | Change for UI SDK apps |
| --- | --- |
| `shadcn-config-present` (`high-confidence.ts:422-443`) | Not applicable when `uiSdk` is set and there's no `components.json` (done in slice 1) |
| `components-aliases-resolve`, `button-icons-have-data-icon`, `alert-anatomy`, `input-group-composition`, `questionnaire-item-composition`, `button-group-holds-only-buttons` | Already not applicable without `components.json`. Keep them, and make the messages say "shadcn" explicitly |
| `items-belong-to-groups` | UI SDK containment comes from IX1, so skip UI SDK instances |
| `forms-have-labels`, `icon-buttons-have-labels`, `links-have-accessible-names` (`accessibility.ts`) | Skip UI SDK part instances (AR2 owns them); keep native elements |
| `invalid-fields-associated-with-errors` | Recognize UI SDK `Field` + `FieldError` as associated (the parts manage `aria-describedby`) |
| `command-menu-present` / `command-menu-hotkey-present` | Recognize `@ui-sdk/react/command`, and `registerShortcut` / the `shortcuts` hook for the hotkey |
| `dialog-focus-trap-works` | Recognize `@ui-sdk/react/dialog`, `alert-dialog` and `drawer` as managed focus |
| `keyboard-navigation-works` | Recognize UI SDK composite entries (listbox, menu, tabs, tree, toolbar, radio, accordion) |
| `mobile-nav-present` | Recognize `Drawer` and `NavigationMenu` from UI SDK as panel and nav |
| `toast-runtime` (used by `toast-provider-mounted`, `toast-provider-present`) | Add `@ui-sdk/react/toast` to `TOAST_RUNTIMES` (`toast-runtime.ts:67-79`), once its mounting contract is verified from `docs/components/toast.md` |
| `theme-provider-configured`, `theme-hydration-safe` | Recognize `createColorScheme` / `@ui-sdk/react/preferences` as theme state |
| `pointer-target-size-passes`, `cmdk-item-state-variants-use-values` | No change (library-neutral or cmdk-specific) |

## Rendered checks (slice 13)

This is an agent-readiness mode for `--check-ui <url>`. It stays read-only,
calls no model, and never calls `act`.

It reads UI SDK parts from the DOM by `data-slot` (the prefix map comes from
the manifest) and checks:

- every interactive root has an accessible name (computed by the browser);
- no two visible parts collide under AR4's word-subset rule;
- the `data-agent-confirm`, `data-agent-hidden` and `data-agent-secret` marks
  the static rules expected are present in the DOM;
- the page has no horizontal overflow at 320px with parts open (reusing the
  existing overflow measurement).

If the page exposes a bridge on `window` (AR7's pattern), it takes one
`snapshot()` and diffs it with the static expectations:

- missing labels;
- components the static index expected but the snapshot doesn't list.

A bridge reachable in a production build is reported under AR7.

Tests are e2e against an in-repo UI SDK fixture app under `test/e2e/`.
