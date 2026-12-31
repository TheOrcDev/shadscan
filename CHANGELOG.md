# Changelog

All notable changes to shadscan will be documented in this file. Releases use
semantic versioning, with prereleases published under the npm `next` tag and
stable releases published under `latest`.

## Unreleased

### Added

- Discovery detects [UI SDK](https://ui-sdk.dev) (`@ui-sdk/react` and
  `@ui-sdk/core`) from the package's dependencies, falling back to the
  workspace root's `package.json` when a monorepo hoists them there. The
  report gains an optional `uiSdk` object (`coreVersion` and `reactVersion`
  are the declared ranges; `supported` says whether the rules know the
  `@ui-sdk/react` version). It is present only for UI SDK projects, and a
  workspace report carries it when any scanned package uses UI SDK.
- The CLI ships a generated UI SDK manifest for the upcoming UI SDK rules:
  every public `@ui-sdk/react` and `@ui-sdk/core` entry, and for each of the
  55 shipped components its parts, Composition-tree parents, data slots and
  attributes, and `agent` key, read from the docs and type declarations of
  the pinned `@ui-sdk/react@0.1.0-beta.24`. A hand-curated overlay adds the
  naming, secret-field and confirm facts the trees don't carry.
  `pnpm docs:ui-sdk` regenerates it, and `pnpm docs:check` fails when it's
  stale. No rules use it yet.
- A new `agent-ready` category, "Agent-ready UI" (weight 40), comes first in
  the category list and in `--category` for the CLI, MCP, the hosted API and
  the GitHub Action. Its rules run only for projects that declare
  `@ui-sdk/react` (see the UI SDK rules below). A project without
  `@ui-sdk/react` gets no `agent-ready` entry in `categories` or
  `scope.categories`, so its score, grade, findings and work items don't
  change. A UI SDK project lists it as not applicable while its rules are in
  burn-in.
- Reports gain `agentReady`, the primary Agent-ready UI score and grade
  (`{ "score", "grade" }`), scored from the `agent-ready` category alone. It is
  `null` when the category doesn't apply, which is every project until the
  agent-ready rules are promoted after burn-in. A workspace report pools it
  across applications, as it does `score`. The MCP `scan` tool returns it
  too. Agent-ready work items lead the agent handoff, and the handoff
  suggests the upstream `ui-sdk` skill
  (`npx skills@latest add vercel-labs/ui --skill ui-sdk`) when there are
  any. `--fail-under` still gates the overall score.
- The first UI SDK rules, in the Foundation and Agent-ready UI categories.
  They run only for projects that declare `@ui-sdk/react` (directly or
  through a hoisting workspace root), so every other report gains no
  findings. Each launches at low confidence and stays out of the score until
  the rules are promoted after burn-in: a fail is reported as an advisory
  and doesn't lower the score, and a pass doesn't raise it
  (`impactsScore: false` on every status), so the rules can't bias a UI SDK
  app's score upward.
  - `ui-sdk-packages-aligned` checks that `@ui-sdk/react` and `@ui-sdk/core`
    are both declared at the same exact version (a hoisted `@ui-sdk/core`
    counts), that `react` and `react-dom` are 19 or newer, and, when the app
    has a `tsconfig.json`, that `@types/react` is 19.2.10 or newer. A range
    it can't compare (`workspace:*`, `catalog:`, `latest`), or a
    `@ui-sdk/react` version outside the supported range, is an advisory that
    names the declared and supported versions.
  - `ui-sdk-public-entries-only` checks every `@ui-sdk/react` and
    `@ui-sdk/core` import, re-export and dynamic import (type-only ones
    included) against the manifest's public entries. The `@ui-sdk/react`
    package root, `internal/` paths, `dist/` paths and unlisted entries
    fail, one evidence item per import, naming the public entry to use where
    it can (`@ui-sdk/react/dist/components/select/index.js` becomes
    `@ui-sdk/react/select`, and a part imported from the root maps to its
    component's entry). An unlisted entry is an advisory instead when the
    declared `@ui-sdk/react` version is outside the manifest's range.
  - `ui-sdk-layer-css-imported` checks, for apps that render UI SDK
    components, that `@ui-sdk/core/layer.css` (or `web.css`, which bundles
    it) is imported. It looks in the global stylesheet (discovery's
    stylesheet, or the one the root layout or entry module imports),
    following its local `@import`s, and also accepts an import from
    JavaScript. A missing import fails; one that comes after
    `@import "tailwindcss"`, a project with no global stylesheet, and a CSS
    Modules-only project are advisories.
  - `ui-sdk-agent-context-present` (Agent-ready UI) checks that coding agents
    are pointed at the UI SDK docs that match the installed version: an
    `AGENTS.md`, `CLAUDE.md`, Cursor rule or Copilot instructions file, in the
    package or the workspace root, that mentions
    `node_modules/@ui-sdk/react/docs/llms.txt`, or the `ui-sdk` skill
    installed under `.agents/skills`, `.claude/skills` or in
    `skills-lock.json`. One that mentions UI SDK but points elsewhere (the
    online docs) is an advisory; no agent context fails, and the remediation
    quotes the upstream Quick Start note and skill command.
  - `ui-sdk-controls-named` (Agent-ready UI) checks that every rendered UI
    SDK control has the accessible name agents find it by. Buttons,
    triggers and toggles need visible text or `aria-label`; items and tabs
    need visible text (`aria-label` on an item is ignored, so an item named
    only by it fails); form controls need a `FieldLabel` in their own
    `Field`, their label part (`SelectLabel`), a named inner part
    (`SliderThumb`, `NumberInputControl`), a `Label` or `<label>` around or
    pointing at them, or `aria-label`; dialog, alert dialog and drawer
    content needs its title part or `aria-label`; a `TabsList` needs
    `aria-label`; and a `createParts` root whose role is a group
    (`radiogroup`, `toolbar`, …) needs `aria-label`. Dynamic text
    (`{t("save")}`) counts as a name. Controls marked `data-agent-hidden`
    or `aria-hidden` are skipped. A spread, a `render` function, children
    that are a function of state, or a component child whose text can't be
    read is an advisory that names the boundary.
  - `ui-sdk-controls-are-parts` (Agent-ready UI) flags native `button`,
    `input` (except `type="hidden"`), `textarea` and `select` elements, and
    a bare `FieldControl`, in files that render `@ui-sdk/react` components
    and the components they mount: agents only see UI SDK parts. A native
    element passed as a part's `render` element (or returned by its
    `render` function) is fine. The fail gives the count and the first 5,
    each naming the part to use (`<input type="checkbox">` becomes
    `Checkbox`). Controls that all sit inside `data-agent-hidden` are an
    advisory, since hiding them is deliberate.
  - `ui-sdk-labels-unambiguous` (Agent-ready UI) compares the static names
    of UI SDK controls rendered by the same component (items only within
    their own list): lowercased, without accents, split into words. A pair
    where one name holds every word of the other fails ("Tip" and "Custom
    tip", or a "Water the plants" button and a "Done today: Water the
    plants" checkbox), since a label matches every label that holds its
    words. A trigger and the controls inside the overlay it opens, controls
    in two different overlays, a control and the parts inside it, and parts
    owned by their component's entry (number-input steppers, the password
    toggle) aren't compared. Collisions in `.map` rows, or between controls
    in differently labelled sections (two "Name" fields under "Billing" and
    "Shipping"), are advisories. Dialog content, tab lists and group roots
    aren't compared.
  - `ui-sdk-overlays-addressable` (Agent-ready UI) fails a `Dialog` or
    `AlertDialog` with several triggers (inside it, sharing its
    `controller`, or one per `.map` row) whose content has no
    `keepMounted`; a `MenuTrigger` rendered per row, in its own `Menu`,
    whose name is the same in every row; a `Tooltip` shared by several
    triggers without `aria-label`; an `Avatar` without `role="img"` and
    `aria-label` (unless `aria-hidden`); and an `Accordion` with two or more
    written `AccordionItem`s and no `aria-label`. A `Menu` shared between
    rows, dialog content rendered by another component, and a spread that
    may set the name are advisories.
  - `ui-sdk-links-pressable` (Agent-ready UI, info) applies once the app
    creates an agent bridge (`createAgent`). It reports how many `<a href>`
    and router links (`next/link`, React Router, TanStack Router) in files
    that render UI SDK components are a part's `render` element, which
    agents can press, and lists the ones in the app's navigation (`nav`,
    Navigation Menu, Menubar, Toolbar, Pagination) or used as a primary call
    to action (in a dialog, drawer, popover or card) that aren't. Links in
    prose or in a `<footer>` never count against it.

### Changed

- The JSON report schema version is now 11 for the required `agentReady`
  field and the `agent-ready` category above. A report for a project without
  UI SDK differs from schema 9 only in `schemaVersion`, `rulesetVersion` and
  `agentReady: null`.
- The JSON report schema version was 10 for the optional `uiSdk` field
  above. Reports for projects without UI SDK are otherwise unchanged, and the
  GitHub Action (which reads `score` and `grade`) is unaffected. The hosted
  API's OpenAPI document gains `uiSdk` and now lists every framework adapter
  in `framework.adapter`.
- `uiSdk.supported` now comes from the manifest's supported range,
  `>=0.1.0-beta.24 <0.1.0`: this beta and later prereleases of 0.1.0. A
  declared `@ui-sdk/react` range that can't reach it (such as
  `0.1.0-beta.20`) reports `false`; one that isn't a semver range
  (`workspace:*`, `catalog:`, `latest`) still reports `true`.
- A UI SDK app without `components.json` is no longer told to add shadcn
  config: discovery drops the "components.json was not found" warning and
  `shadcn-config-present` is not applicable for it. A project that has
  `components.json` (parseable or not) is checked as before, with or without
  UI SDK.
- Advance the bundled ruleset to `2026.12.57` (from `2026.11.47`) for the
  `shadcn-config-present` change and the UI SDK rules above. Reports carry
  the new ruleset version; scores change only for UI SDK apps without
  `components.json`.
- The site now shows one `@shadscan/cli` command spelling per package
  manager, the same ones the CLI prints in `verification.shadscanCommand`:
  `npx --yes`, `pnpm dlx`, `yarn dlx --package @shadscan/cli shadscan`, and
  `bunx`. The home page, the command menu, and the scan page's local scan
  command now use `npx --yes` instead of `npx`; the docs' yarn commands drop
  `--quiet`; and the Claude Code MCP command on the docs, in the README, and
  in the MCP guide uses `npx --yes` instead of `npx -y`. This changes only
  the site and repository docs, not the CLI.

## 0.18.0 - 2026-12-01

### Added

- [`--staged`](https://github.com/TheOrcDev/shadscan/issues/103) scans the
  content staged in the Git index instead of the working tree, and
  `shadscan setup --pre-commit` now writes hooks (and manual steps for hook
  managers) that pass it. A partially staged commit (`git add -p`) is gated
  on exactly what it will record: unrelated unstaged edits no longer block a
  correct commit, and a staged regression reverted only on disk no longer
  passes. The CLI exports the index's regular files to a private temporary
  directory, honors the `GIT_DIR` and `GIT_INDEX_FILE` that Git sets for
  hooks (so `git commit -a` and `git commit <path>` are gated by the index
  they record), and removes the export afterwards, including on Ctrl-C.
  Symlinks, submodules, untracked and ignored files, and `tsconfig` `extends`
  chains into installed packages are not available in staged mode. A project
  outside a Git worktree, or an index with unresolved conflicts, fails with
  `PROJECT_NOT_FOUND`, and `--staged` cannot be combined with `--apply`,
  `--list-projects`, or `--check-ui`. Hooks generated by earlier versions pin
  a CLI without `--staged` and keep scanning the working tree; remove such a
  hook and rerun `setup --pre-commit` to gate staged content.

### Changed

- **Breaking:** the published CLI now requires Node.js 22.12 or newer
  (`engines.node` is `>=22.12.0`); 0.17.1 and earlier supported Node.js 18.
  The bundled Commander 15 and the rendered UI check's Playwright runtime no
  longer support Node.js 18, and CI tests the packed CLI on Node.js 22.12 and
  26. The release gate, contributor guide, and READMEs now state the same
  floor.
- Advance the bundled ruleset to `2026.11.47` (from `2026.08.46`) for the rule
  fixes below. Reports carry the new ruleset version, and scores can change
  without any change to the scanned source.
- The CLI contract now documents `shadscan setup --pre-commit` exit statuses.
  `--dry-run` exits `0` for every plan. Without `--dry-run`, a manual plan
  still exits `1`, because the requested install could not be performed, and
  setup now also writes `No files were changed; follow the manual steps
  above.` to stderr.
- The CLI now loads the scan pipeline, including the TypeScript compiler and
  every rule, only when a command actually scans. `--version`, `--help`, and
  `--list-projects` start roughly 2.5x faster (about 195 ms to 70 ms locally).
  The packed CLI now ships code-split chunks under `dist/chunks/`; the library
  entry `dist/index.js` is unchanged.
- Workspace scans now audit at most 25 library packages, alongside the
  existing cap of 25 applications. Packages are kept in workspace-relative
  path order, and every package dropped by either cap is counted in
  `workspace.truncated`; the human report and `--list-projects` now say
  "package(s)" instead of "application package(s)". A monorepo with hundreds
  of design-system packages previously ran a full audit of each one, even
  though library findings do not pool into the score while applications are
  present. Each package is also discovered once per scan instead of two or
  three times.
- Scans repeat much less work. Reports are unchanged apart from timing fields.
  - The component render graph is built once per scan and shared by
    `nav-landmarks-have-names` and `button-group-holds-only-buttons` instead
    of once per rule. Module resolution is memoized per containing file,
    registered components are indexed per file, and navigation relevance is
    memoized, so deeply shared component trees no longer cost time
    exponential in their depth.
  - Each source file is parsed once per scan and its syntax tree is shared by
    every rule; some files were previously parsed up to six times.
  - The source loader canonicalizes the scan root once instead of once per
    file and reads up to 16 files concurrently, with the same sorted order,
    file cap, and byte budget.
  - The shared syntax-tree walker is iterative with one ancestor stack, so it
    allocates less, can stop early, and cannot overflow the call stack on
    deeply nested expressions.
  - Rule helpers that inspect one scope walk only that scope, per-file
    declaration and owner indexes are cached, and regular expressions built
    from names are memoized.

### Fixed

- A rule that throws an unexpected error no longer aborts the whole scan. Its
  finding becomes a low-confidence `not-applicable` result that cannot move
  the score, the report gains the warning `Rule <id> could not complete
  (<ErrorName>); its result is excluded from the score.`, and source coverage
  is marked `partial`, so `--fail-under` does not certify the run. Only the
  error's class name is reported, never its message. Cancellation and
  deadlines still stop the scan, and a failure while parsing the project's
  sources, which every rule shares, still fails the scan instead of producing
  a near-empty partial report.
- Workspace reports now aggregate source coverage and warnings from every
  scanned package. The pooled report previously came from a fresh discovery
  that no rule had run against, so it said `coverage.source: "complete"` even
  when a package hit the file cap, the byte budget, or the per-file size
  limit. Coverage is now `partial` when any scanned package, library or
  application, was only partly read, so `--fail-under` fails that workspace
  scan, and each package's warnings appear once, prefixed with its directory
  (`apps/admin: …`, or `(root): …` for a package at the workspace root).
- A `package.json` or `components.json` that starts with a UTF-8 byte order
  mark, as some Windows editors write, is now parsed instead of failing with a
  raw `SyntaxError` or, at a workspace root, silently disabling workspace
  detection. A `package.json` that is not valid JSON or not a JSON object,
  such as `null`, now fails with `INVALID_PROJECT_METADATA` and a message
  naming the file (for example `package.json must contain a JSON object.`)
  instead of a later `TypeError`, and an unreadable workspace root manifest is
  listed as skipped instead of being ignored. A non-object `components.json`
  is reported as unparseable.
- When `components.json` names no Tailwind stylesheet, the fallback now picks
  one deterministically (`app/globals.css`, then `globals.css`, then
  `index.css`, then the shallowest path, then code-unit order) instead of the
  first file in directory-read order, which differs between filesystems such
  as APFS and ext4. The fallback no longer follows symbolic links. This can
  change which stylesheet `cmdk-item-state-variants-use-values` reads in
  projects with several `.css` files under `src/`.
- `vite.config.mjs`, `.mts`, `.cjs`, and `.cts` are now indexed and parsed, so
  their `resolve.alias` entries resolve like those in `vite.config.ts`. They
  were silently ignored, with no partial-coverage warning or render-graph
  boundary.
- Rules that follow imports across modules, including `mobile-nav-present`,
  `async-action-pending-state`, the toast provider checks,
  `validation-wired-to-form`, `field-errors-rendered`, and mounted-component
  traversal, now resolve statically readable Vite `resolve.alias` entries the
  same way the render graph does, with tsconfig `paths` taking precedence. A
  Vite-only alias such as `~/components/x` previously resolved in the render
  graph but not in these rules, which silently missed the imported files.
- [`components-aliases-resolve`](https://github.com/TheOrcDev/shadscan/issues/78)
  now follows solution-style `tsconfig.json` files, the default in the Vite
  React template, whose `paths` live in a referenced config such as
  `tsconfig.app.json`. When the root config defines no `paths`, the first
  directly referenced config inside the scan boundary that does is used, and
  the evidence points at it. Every shadcn alias in such projects was
  previously reported as having no resolvable mapping roots.
- [`theme-provider-mounted-in-shell`, `theme-hydration-safe`, and the toast provider checks](https://github.com/TheOrcDev/shadscan/issues/98)
  now share one root-shell discovery. Next App Router root layouts under route
  groups or dynamic segments, such as `app/(shop)/layout.tsx` or
  `app/[locale]/layout.tsx`, are found as any `layout.*` that renders
  `<html>`, and a Vite app's shell starts at the module script `index.html`
  references before the `src/main`, `src/index`, and `src/App` fallbacks. The
  theme checks now evaluate every root shell, so each root layout must mount a
  theme provider and each document shell needs `suppressHydrationWarning`; a
  toast mount in any root shell still counts.
- [`theme-provider-mounted-in-shell`, `toast-provider-mounted`, and `toast-provider-present`](https://github.com/TheOrcDev/shadscan/issues/89)
  now follow the local wrapper components a root shell renders, up to three
  imports deep, so the common `<Providers>{children}</Providers>` layout whose
  `components/providers.tsx` mounts `ThemeProvider` and `<Toaster />` passes.
  Only components imported and rendered in a wrapper's own element tree are
  followed, not route elements passed as data such as
  `<Route element={<Settings />} />`, and the evidence points at the file that
  renders the provider.
- [`global-hotkeys-are-safe`](https://github.com/TheOrcDev/shadscan/issues/87)
  now resolves a key handler by lexical scope, so a hoisted
  `function onKeyDown` or a component-level handler declared after the
  `useEffect` is inspected instead of reported as uninspectable, and a
  same-named binding in another function is ignored. Cleanup must now come
  from the nearest function that registered the listener: a
  `removeEventListener` in a different effect of the same component no longer
  satisfies the check, and a listener added inside a nested callback must be
  removed there. A `signal` option still counts as cleanup.
- [`global-hotkeys-are-safe` and `theme-hotkey-present`](https://github.com/TheOrcDev/shadscan/issues/94)
  now recognize typing-target guard predicates imported from another project
  module, such as `import { isTypingTarget } from "@/lib/dom"`, through named,
  default, and re-exports up to four hops. The guard's argument no longer has
  to mention `target`, so `if (isEditable(e)) return;` counts when the
  predicate reads `e.target`. The predicate must still check inputs,
  textareas, selects, and contenteditable elements on the focused element; a
  page-wide `querySelectorAll` helper does not count.
- [`async-action-pending-state`](https://github.com/TheOrcDev/shadscan/issues/93)
  now follows a pending value through a component that reads it from a
  non-destructured `props` parameter (`props.isPending`), so a chain such as
  page → `SaveForm(props)` → `SubmitRow({ busy })` passes. A same-named
  property on another object, such as `other.isPending`, still does not count.
- [`validation-wired-to-form`](https://github.com/TheOrcDev/shadscan/issues/97)
  now recognizes throwing schema calls as form validation: `parse(…)`,
  `validate(…)`, and `validateSync(…)` on schema-named receivers such as
  `signupSchema`, and valibot's `v.parse(…)`. `JSON.parse(…)` and `validate(…)`
  on other receivers still do not count.
- [`invalid-fields-associated-with-errors`](https://github.com/TheOrcDev/shadscan/issues/79)
  now understands the stock shadcn error patterns. A control that is the
  direct child of the project's shadcn `FormControl` passes when its
  `FormItem` renders a `FormMessage`, because `FormControl` injects
  `aria-describedby` at runtime. A control inside a shadcn `Field` or
  `FormItem` that renders a sibling `FieldError` or `FormMessage` now gets an
  advisory asking for an explicit `id` reference instead of a failure.
  Same-named local wrappers, deeper nesting, and controls rendered from a
  render prop are not special-cased.
- [`personal-data-autocomplete-present`](https://github.com/TheOrcDev/shadscan/issues/99)
  now matches telephone and card field names by whole tokens and checks
  `type="password"` first, so a password named `telegramBotToken` and fields
  such as `hotelAddress`, `intelContactName`, or `accountFullName` no longer
  expect `tel` or `cc-*` purposes. Names such as `phoneNumber`, `tel_number`,
  and `ccNumber` are still detected.
- [`icon-buttons-have-labels`](https://github.com/TheOrcDev/shadscan/issues/81)
  now reads the accessible name from the single child of a static `asChild`
  Button, so
  `<Button asChild size="icon"><Link aria-label="Settings">…</Link></Button>`
  passes. The `aria-label`, `aria-labelledby`, and `title` on the slotted child
  count, and a dynamic child label is advisory.
- [`images-have-alt`, `iframes-have-title`, and `links-have-accessible-names`](https://github.com/TheOrcDev/shadscan/issues/80)
  now report an advisory instead of a failure when an element has no explicit
  `alt`, `title`, or accessible name but a spread such as `{...props}` could
  supply it, so wrappers like `<img {...props} />` no longer hard-fail. These
  rules and `button-icons-have-data-icon` share one spread helper. An explicit
  attribute is still validated as written.
- [`button-icons-have-data-icon` and `focus-visible-not-suppressed`](https://github.com/TheOrcDev/shadscan/issues/88)
  now parse `className` with one shared helper. It reads string and template
  literals, `+` concatenation, `cn`/`clsx`/`cx`/`classNames`/`twMerge`/
  `twJoin`/`cva` calls (including `cva` variants and compound variants),
  conditional branches, and render-prop className functions. It keeps
  always-applied classes apart from conditional ones and from strings passed
  to calls it does not recognise. A label such as
  `<span className={cn("sr-only")}>` is now treated as hidden, so icon-only
  buttons are no longer asked for position metadata. Strings in calls it does
  not recognise never hide a label, but they still count for outline
  suppression.
- [`focus-visible-not-suppressed`](https://github.com/TheOrcDev/shadscan/issues/84)
  now reads CSS rules declaration by declaration. An outline removal is
  detected without a trailing semicolon (the last declaration in a rule, or
  minified `.a{outline:0}`) and with `!important`; the declaration that wins
  within a rule decides, so `outline: 2px solid; outline: none` removes the
  outline; commented-out declarations are ignored; and
  `box-shadow: none !important` no longer counts as a visible focus
  replacement.
- [`form-buttons-have-explicit-type`](https://github.com/TheOrcDev/shadscan/issues/83)
  no longer fails a dynamic `type`. A conditional of literals such as
  `type={isPrimary ? "submit" : "button"}` is validated branch by branch, and
  an expression that cannot be resolved statically is reported as advisory
  instead of a missing type.
- [`forms-have-labels`](https://github.com/TheOrcDev/shadscan/issues/82) no
  longer requires a `<label>` for native
  `<input type="submit|reset|button|image">` controls, which are named by their
  `value` (or `alt` for `type="image"`). Submit and reset inputs without a
  `value` use the browser's default label, a dynamic `value` or `alt` is
  advisory, and an input button with no name still fails.
- [`route-loading-boundary-present`](https://github.com/TheOrcDev/shadscan/issues/95)
  no longer lets one TanStack route's `pendingComponent` cover every other
  loader route. Only `defaultPendingComponent` passed to `createRouter` counts
  as app-wide pending coverage; a route-level `pendingComponent` covers its own
  route.
- [`heading-structure-sane`](https://github.com/TheOrcDev/shadscan/issues/86)
  no longer reports two h1s, or a heading-level skip, between mutually
  exclusive branches of one conditional such as
  `isSignedIn ? <h1>Dashboard</h1> : <h1>Welcome</h1>` or `if`/`else`
  branches. Headings that can render together are still compared.
- [`status-messages-announced`](https://github.com/TheOrcDev/shadscan/issues/90)
  no longer treats every `isLoading ? … : …` or `isPending ? … : …` ternary as
  a status message. A loading ternary now counts only when the branch rendered
  while loading carries text — a string, template, translated string, JSX
  text, or a message-shaped value — so skeletons and spinners no longer fail.
- [`empty-state-present`](https://github.com/TheOrcDev/shadscan/issues/85)
  no longer treats every `useQuery` call as a data-backed collection. Query
  data now has to be used as a collection — iterated with `map`, `flatMap`, or
  `filter`, or checked by `.length` — so single-record fetches such as
  `const { data: user } = useQuery(...)` no longer fail; `useInfiniteQuery`
  still counts as a list. Rendered `.map` detection now also recognizes
  `items`, `posts`, `tasks`, `products`, `todos`, `orders`, and similar
  collection names, and the empty-state check accepts the same names. Named
  lists mapped inside link or option containers (`nav`, sidebar menus,
  dropdown and command menus, selects, tab lists, breadcrumbs) are no longer
  treated as data collections; lists in content regions such as `<main>`,
  `SidebarInset`, or `TabsContent`, and mapped query data, still count.
- [`mobile-nav-present`](https://github.com/TheOrcDev/shadscan/issues/96)
  now passes when a navigation component is rendered inside `SheetContent` or
  `DrawerContent` by another component — in a separate module or the same
  file — whose own scope has a responsive mobile trigger. The panel must render
  the component that owns the navigation, resolved through its import, so an
  unrelated Sheet or a trigger in another component still fails.
- [`metadata-title-description-complete`](https://github.com/TheOrcDev/shadscan/issues/91)
  now recognizes Next metadata published through export declarations, such as
  `export { metadata }`, `export { siteMetadata as metadata }`, and
  `export { metadata } from "@/lib/seo"`, following imports and re-exports
  within the scanned project. Such root layouts previously failed as having no
  complete metadata export; a value that cannot be resolved within the scan is
  treated as unknown rather than missing.
- [`metadata-title-description-complete` and `social-preview-present`](https://github.com/TheOrcDev/shadscan/issues/92)
  now accept dynamic values as present metadata in TanStack Start `head()`
  meta entries and in Pages Router and Inertia `<Head>` markup, such as
  `{ title: loaderData.title }` or `content={post.excerpt}`, as they already
  did for Astro. Empty values (`""`, `null`, `undefined`) still do not count.
  TanStack meta entries are now read from the syntax tree, so `title:` or
  `content:` keys in loader data, schemas, or types no longer satisfy the
  checks, and `head() {…}` method shorthand is recognized.
- `suspense-fallback-useful` now checks namespaced boundaries such as
  `<React.Suspense>`, and treats a fragment fallback that only wraps a dynamic
  expression (`<>{skeleton}</>`) as unverifiable instead of empty.
- `responsive-shell-present` only accepts breakpoint evidence from the app
  shell or components it mounts, so an unrelated page using `md:` no longer
  satisfies the check or becomes its evidence.
- `mobile-overflow-absent` no longer flags fixed widths that cannot win inside
  CSS `min()` or above a `clamp()` minimum, such as `min(100%, 640px)`.
- `not-found-recovery-present` reports an advisory instead of failing when
  the rendered component traversal hits its file limit before finding a
  recovery control.
- `toast-provider-mounted` no longer claims a toast-like component is mounted
  when no toast runtime dependency is installed.
- `social-preview-present` only accepts App Router metadata when the
  `openGraph` or `twitter` object declares `images` itself, so an `images` key
  from a later, unrelated object no longer satisfies the check.
- `public-app-seo-files-present` only treats app-wide indexing opt-outs as
  making robots and sitemap files optional, so a single `noindex` page no
  longer disables the check. App-wide opt-outs are a `noindex` in the root
  layout or document or a shared Astro layout, an `X-Robots-Tag: noindex`
  header in `next.config.*` or a middleware/proxy file, and a robots rule that
  disallows `/` for every crawler. Robots modules that return
  `disallow: "/"` are now recognized, while rules that block only one crawler
  (such as GPTBot) no longer count as opting out.
- `no-starter-copy` matches starter-template strings case-sensitively, so
  prose such as "create next app" no longer fails the check.
- `route-loading-boundary-present` now recognizes more runtime-dynamic Next
  pages: `export default Page` naming a `const` arrow or function expression,
  namespace imports such as `import * as h from "next/headers"`, and request
  APIs called from same-file or imported child components the page renders.
  Calls inside inline `"use server"` actions and child modules that provide
  their own Suspense fallback are not counted.
- React Router route-module helpers now read `.js` and `.ts` modules, so
  JS-only apps get loader, `HydrateFallback`, `meta`, and `ErrorBoundary`
  detection. Resource routes (a loader without a default export) no longer
  require pending UI.
- `--fail-under` now accepts only a plain decimal integer from 0 to 100. An
  empty value, such as an unset CI variable, previously parsed as `0` and
  silently disabled the score gate; it and spellings like `1e2`, `0x50`, `080`,
  or `80.0` now fail as invalid arguments.
- `--list-projects --format json` now prints the same JSON workspace listing
  as `--list-projects --json`. It previously ignored `--format` and printed
  the human listing, so piping it to a JSON parser failed.
- `shadscan setup --pre-commit` now canonicalizes the project path before
  comparing it with the repository root that Git reports. A project reached
  through a symlink, such as `/tmp/app` on macOS where `/tmp` is
  `/private/tmp`, was misclassified as outside the worktree and only got a
  manual plan.
- `--check-ui` browser launches can now be interrupted. Ctrl-C, SIGTERM, and
  the 60-second check deadline stop every launch attempt immediately,
  including fallback attempts, and a browser that finishes starting after the
  interruption is closed.

### Security

- `--check-ui` now launches Chromium with its sandbox enabled; Playwright's
  default had launched it with `--no-sandbox`. When the operating system
  blocks the sandbox, as on GitHub-hosted Ubuntu 24.04 runners or when running
  as root, the check retries once without it and writes one `Warning:` line to
  stderr, leaving stdout and `--json` output clean. Other launch failures
  never trigger the unsandboxed retry. The new `--no-browser-sandbox` flag or
  `SHADSCAN_BROWSER_SANDBOX=0` launches unsandboxed directly, with no warning,
  and `SHADSCAN_BROWSER_SANDBOX=1` requires the sandbox and fails with
  `OVERFLOW_BROWSER_UNAVAILABLE` instead of falling back. The flag takes
  precedence over the variable.
- Workspace discovery no longer follows symbolic links when it looks for
  packages, and a package whose real path resolves outside the scan boundary
  is skipped with `The package resolves outside the scan boundary.` instead of
  audited. A symlinked directory such as `packages/ext -> /elsewhere/repo`
  previously let a local workspace scan read and report code outside the
  repository under in-repo paths, and symlink cycles could be walked.
- Upgrade the `zod` dependency to `4.6.6`, past
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
  (unbounded memory use validating oversized constrained collections,
  unpatched below 4.6.6).
- Upgrade the `cross-spawn` dependency to `7.1.2`, past
  [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
  (command injection on Windows when spawning batch files, unpatched below
  7.1.0).

## 0.17.1 - 2026-08-23

### Fixed

- `toast-provider-present` and `toast-provider-mounted` now recognize mounted
  Base UI toast wrappers backed by `@base-ui/react/toast`, whose installed
  dependency is declared as `@base-ui/react`. Recognition still requires the
  exact toast subpath and verifiable runtime provenance, so unrelated Base UI
  primitives do not satisfy either check.

## 0.17.0 - 2026-08-16

### Fixed

- Render surfaces now expand through children-transparent wrappers that the
  analyzer cannot see inside: React's own `Suspense`, `Fragment`, `StrictMode`
  and `Profiler`, and the `nuqs` adapters. A layout that wrapped `{children}`
  in one of these previously hid every page below it — and reported the
  surface as complete while doing so, so nothing downstream knew evidence was
  missing.

### Changed

- `button-group-holds-only-buttons` is now a two-point scored rule (ruleset
  `2026.08.46`). It evaluates mounted Next.js and Vite render surfaces,
  follows shadcn `FormField` and bare react-hook-form `Controller` render
  props plus transparent `FormControl` and Radix `Slot` wrappers, and reports
  uncertain or customized compositions as advisories instead of reducing the
  score.

## 0.16.0 - 2026-08-11

### Added

- Interactive human `--check-ui` runs now show an immediate three-phase stderr
  checklist: `Resolving UI target`, `Checking mobile and desktop layouts`, and
  `Preparing UI report`. JSON, CI, `TERM=dumb`, non-TTY stderr, and
  `--no-interactive` runs remain quiet.

## 0.15.0 - 2026-08-11

### Added

- `--check-ui <url>` is now the public entry point for deterministic rendered
  UI checks, with horizontal overflow as its first check and room for more
  browser-based checks under the same command. The existing
  `--check-overflow` flag remains a compatibility alias while help,
  documentation, and agent prompts use the broader command.

### Changed

- The public copy-paste AI prompt now combines the deterministic source audit
  with project-aware rendered UI verification across every detected
  application, including monorepo apps, their concrete local pages, and their
  confirmed production deployments. It uses `--check-ui`, batches larger route
  manifests, and reports dynamic, authenticated, or otherwise blocked coverage
  instead of inventing URLs or claiming an incomplete pass.
- The landing-page and documentation prompt previews now show ten rows by
  default, with accessible Read more and Read less controls that leave copied
  prompt text complete.

### Fixed

- Rendered UI checks now follow narrowly validated canonical server redirects
  between a conventional two-label apex host and its `www` host or from HTTP
  to HTTPS, then pin the resolved origin for every requested route. HTTPS
  downgrades, unrelated origins, project subdomains, and client-side
  cross-origin navigations remain blocked.

## 0.14.0 - 2026-08-10

### Added

- A standalone `--check-overflow <url>` CLI mode that opens an already-running
  local or deployed app in isolated Chromium contexts and treats any
  document-level horizontal overflow or forced root scrollbar as a critical
  failure at fixed mobile (320 × 820) and desktop (1440 × 1000) viewports.
  Repeatable `--route` options cover up to ten same-origin pages, human and
  versioned JSON reports include bounded likely-culprit evidence, and
  operational failures stay separate from product failures. This rendered
  check does not add a catalog rule, score, or grade and leaves the static
  source audit unchanged.

## 0.13.0 - 2026-08-10

### Fixed

- [`validation-wired-to-form` and `field-errors-rendered`](https://github.com/TheOrcDev/shadscan/issues/32)
  now follow statically provable React Hook Form state through project-owned
  custom hooks (ruleset `2026.08.45`). Provider hooks no longer have to render
  their own error UI, while unresolved or dynamic hook flow remains advisory
  instead of borrowing evidence from unrelated forms.

## 0.12.0 - 2026-08-10

### Added

- A new scored rule, `cmdk-item-state-variants-use-values` (ruleset
  `2026.08.44`), detects command-item styles that treat cmdk's boolean
  `data-selected` or `data-disabled` attributes as presence-only states. It
  accepts explicit `=true` selectors and follows the configured Tailwind CSS
  import graph so `shadcn/tailwind.css` and equivalent value-aware custom
  variants remain valid. This catches command palettes where every row appears
  selected because both `data-selected="true"` and `data-selected="false"`
  match the same background utility.

## 0.11.0 - 2026-08-08

### Added

- A new advisory rule, `questionnaire-item-composition` (ruleset
  `2026.07.43`), covering shadcn's new `questionnaire` component. It
  reports two things a caller can get wrong:
  - **A required item with no `QuestionnaireError`.** Validation fails
    with nowhere to say so: the user presses Next, nothing moves, and
    nothing explains why. In shadcn's own example, 5 of 5 required items
    render an error.
  - **An item with no `QuestionnaireTitle`**, which leaves the question
    unlabelled. All 7 items in the example have one.

  The component is a thin styling wrapper over the headless
  `@shadcn/react/questionnaire` primitive, so focus movement, aria wiring
  and error association are not in the file anyone copies. The rule
  checks only what the caller composes, and says nothing about behaviour
  the primitive owns. A dynamic `required` is treated as unknown and
  stays silent.

  Verified against shadcn's published example verbatim: it passes all
  seven items, and reports the right item and line when an error or a
  title is deleted. It ships advisory — the component is days old with no
  adoption, so unlike the rules before it this one could not be burned in
  against real projects.

### Security

- Raise the `js-yaml` override floor to `4.3.1`, past
  [GHSA-5p4m-2wfm-xmqj](https://github.com/advisories/GHSA-5p4m-2wfm-xmqj)
  (quadratic CPU consumption resolving `!!omap`, unpatched in 4.x below
  4.3.1). The floor sat at `4.3.0`, so bumping the direct dependency alone
  left the override dragging the whole tree back.

## 0.10.0 - 2026-08-04

### Added

- A new advisory rule, `button-group-holds-only-buttons` (ruleset
  `2026.07.42`): shadcn's `ButtonGroup` joins its children into one shape,
  and its whole answer to focus is
  `[&>*]:focus-visible:relative [&>*]:focus-visible:z-10` — it lifts the
  focused child above its neighbours rather than lighting the group. That is
  right for buttons, which share a geometry and a ring. Around a text input
  it reads as broken: the input's ring is drawn around its own box, including
  the edge flush against the button, so the ring runs down the middle of a
  control that looks like a single pill. `InputGroup` is the component for
  that composition — its wrapper reacts to descendant focus and
  `InputGroupInput` gives up its own ring — so the rule points there.
  - The rule descends the whole subtree rather than reading direct children,
    because the shape that actually ships wraps the control in a form
    primitive (`ButtonGroup > FormControl > Input`).
  - It reports only text entry. `ButtonGroup` is an open container that
    legitimately holds buttons, selects, separators and arbitrary wrappers,
    and radio, checkbox and submit inputs carry no offset ring, so none of
    those are reported.
  - A group holding a single child is silent. `ButtonGroup` joins with
    `[&>*:not(:first-child)]`, so a lone control is joined to nothing:
    there is no seam and no ring to bisect. A conditional sibling still
    counts, since `{loading ? <Spinner/> : <Button/>}` renders one either
    way.
  - It ships advisory and does not affect scores. Burn-in across nine real
    shadcn projects found four instances and no false positives, but all nine
    share one author, so that is not yet an independent enough sample to
    justify moving anyone's score.

## 0.9.0 - 2026-08-04

### Added

- An MCP server: `shadscan mcp` serves the audit over the Model Context
  Protocol on stdio, with three read-only tools — `scan` (score plus
  actionables, filterable by category, severity, or workspace package),
  `list_projects`, and `explain_rule`. Every call re-scans the current
  file state rather than answering from a cache, results are neutral
  (no roast copy), tool calls can only read inside the roots the server
  was started with, and every response carries the engine, ruleset, and
  schema versions. The library API now also exports `scanWorkspace` and
  `discoverWorkspace`. The MCP SDK is bundled at build time, so the
  published package still installs the same six runtime dependencies;
  the packed-CLI smoke test audits the bundle to keep the SDK's HTTP
  transports out.

## 0.8.0 - 2026-07-30

### Added

- Interactive human scans and pre-commit setup now show an immediate,
  persistent four-phase progress checklist on stderr, while JSON, prompt, CI,
  piped, redirected, and explicitly non-interactive output remain unchanged.

## 0.7.0 - 2026-07-27

### Added

- Monorepo support. Running shadscan at a workspace root now audits every
  React application it finds and pools their findings into one score,
  rather than failing with "the nearest package does not declare React".
  Workspaces are discovered by walking the tree for `package.json` files,
  so pnpm, npm, yarn, bun, Turborepo, Nx and Lerna all work without
  configuration and without adding a YAML parser to the CLI.
  - Each package is classified as an application or a library, and only
    applications feed the score. A React library has no document shell, so
    it fails rules about page titles and favicons it should never satisfy;
    pooling those would penalise a repository for owning a design system.
    Libraries are still scanned and reported with their own score. The
    deciding signal is an application entry point rather than a
    `main`/`exports` field, because internal workspace packages are
    routinely consumed from source through a path alias and declare no
    entry at all.
  - The report lists every package with its own score, adapter and
    classification reason, plus any packages that were skipped and why, so
    the pooled number is explicable rather than mysterious.
  - `--list-projects` prints what discovery found without scanning, and
    `--project <path>` scans a single package.
  - A workspace containing one application takes the single-package path
    unchanged, so the common "app at the root plus shared packages" layout
    keeps its existing score.

### Changed

- The JSON report schema version is now 9. Findings and agent actionables
  gain `packageDir`, agent work items gain `packageDir`, the report gains
  `workspace` (null for single-package scans), and `framework.adapter`
  accepts `mixed` when pooled applications use different adapters. The
  GitHub Action (which reads `score` and `grade`) is unaffected.

### Fixed

- Agent work items are now grouped per package. Grouping matched one
  actionable per rule id, so a pooled report silently dropped grouped
  items for every package after the first and emitted the remainder as
  duplicate entries with no way to tell which package they referred to.
- The scan result page keys findings by package and rule rather than rule
  alone, which in a pooled report collapsed rows and could resolve a work
  item to another package's finding.
- `no-nested-interactive-controls` no longer reports a false positive for
  Base UI's `render` composition (ruleset `2026.07.41`). `<Button render={<Link
  />}>` passes the link through the owner's attributes, and the owner renders
  it *instead of* its own tag, so a single anchor reaches the DOM — but the
  JSX walker sees the link as a descendant of an interactive element and
  flagged it, the same way `asChild` would have before its explicit
  exemption. An element is now exempt only from the element whose attributes
  it is passed to: real nesting through `children` still fails, and an outer
  interactive ancestor still catches a `render` target composed below it.

## 0.6.1 - 2026-07-27

### Fixed

- App Router rules now discover route boundaries and metadata exports on
  Windows, where native path separators previously prevented glob and source
  directory matching (ruleset `2026.07.40`). Contributed by
  [@robert-dudley-p1](https://github.com/robert-dudley-p1) in
  [#8](https://github.com/TheOrcDev/shadscan/pull/8).

## 0.6.0 - 2026-07-27

### Fixed

- Three false negatives reported in
  [#10](https://github.com/TheOrcDev/shadscan/issues/10), all caused by
  rules matching within a single lexical scope while idiomatic React
  composition spreads the implementation across files (ruleset
  `2026.07.39`):
  - `theme-hotkey-present` now recognizes declarative registrations from
    `@tanstack/react-hotkeys` and `react-hotkeys-hook`, resolved through
    the import so a local hook of the same name does not qualify. The two
    libraries express "do not fire while typing" with opposite polarity —
    TanStack's `ignoreInputs` (whose default is conditional on the key
    spec) versus `react-hotkeys-hook`'s `enableOnFormTags` (already
    guarded by default) — so each is evaluated on its own terms. A key
    spec that is not a static literal, or options behind an identifier,
    still fails.
  - `mobile-nav-present` no longer requires `<SidebarProvider>`,
    `<Sidebar>` and a link in one file. The provider mount and the
    sidebar composition are looked up separately and then linked by
    resolving the provider's children, and the link may live in a nav
    sub-component one hop below `<Sidebar>`. An `app-sidebar` module that
    nothing mounts, one rendered outside the provider, and an empty
    sidebar shell all still fail.
  - `async-action-pending-state` now follows a pending value through JSX
    props into the component that owns the trigger, across at most two
    boundaries, tracking renames and recognizing `mutation.isPending`.
    Spread props, unresolvable or external targets, ambiguous exports and
    computed values all end the chain rather than being assumed sound,
    and the failure message says where it stopped.

  Projects using these idioms will see their score rise on upgrade
  without any code change; these three rules are worth 12 points
  combined.

### Changed

- Module resolution, previously reimplemented in five places, is shared
  by the rules that need it, and the confined TypeScript host and parsed
  compiler options are now built once per project instead of once per
  rule.

## 0.5.0 - 2026-07-25

### Added

- A `react-router-framework` adapter (ruleset `2026.07.38`): React Router
  v7 applications running in framework mode — one of the official shadcn
  templates — are detected from the `react-router` dependency plus a
  framework marker (`@react-router/dev` or `react-router.config.*`) and
  an `app/root` module. Declarative and data-mode routers keep using the
  Vite or generic adapter, since `react-router` alone is a plain SPA
  router. Document rules read `app/root.tsx`; metadata comes from the
  `meta` export; not-found coverage accepts an `ErrorBoundary` handling
  `isRouteErrorResponse` or a splat route; `error-boundary-present`
  understands the `ErrorBoundary` export convention; loader-backed route
  modules need `HydrateFallback`, `useNavigation` pending UI, or a
  Suspense fallback. The render graph seeds one surface per route module
  — read from literal `routes.ts` entries when possible, otherwise from
  directory discovery with a boundary reason — and treats `ErrorBoundary`
  and `HydrateFallback` exports as rendered surfaces in their own right.

### Changed

- The JSON report schema version is now 8: `framework.adapter` accepts
  `react-router-framework` and `versions` includes `reactRouter`. The
  GitHub Action (which reads `score` and `grade`) is unaffected.

## 0.4.0 - 2026-07-25

### Added

- An `astro-react` framework adapter (ruleset `2026.07.37`): Astro sites
  with React islands — the setup shadcn/ui officially documents for
  Astro — are detected from the `astro` and `@astrojs/react`
  dependencies plus `.astro` pages under `src/pages`. `.astro` files are
  read as text for document-shell checks (language, title, description,
  favicon, social preview, `404.astro`), their frontmatter is parsed as
  the TypeScript it is to discover which React components each page and
  layout renders, and the component render graph seeds one surface per
  `.astro` page or layout from those islands — server-rendered or
  `client:*` hydrated alike. Toast and theme-provider mounts are traced
  from `.astro` shells into their island components. Astro's `.astro`
  codegen cache is excluded from scanning, Markdown/MDX pages record an
  explicit graph boundary, and Astro sites without React get an error
  naming their UI stack.

### Fixed

- Hosted web scans now retain the files their adapters need. `.astro`
  templates, Laravel's `resources/views/**/*.blade.php` views, and the
  `artisan` marker were dropped during archive extraction, so scanning a
  Laravel or Astro repository through the web scanner or hosted API
  reported it as generic React. Local CLI scans were unaffected.

### Changed

- The JSON report schema version is now 7: `framework.adapter` accepts
  `astro-react` and `versions` includes `astro`. The GitHub Action
  (which reads `score` and `grade`) is unaffected.

## 0.3.0 - 2026-07-24

### Added

- A `laravel-inertia-react` framework adapter (ruleset `2026.07.36`):
  Laravel applications built on Inertia and React — the stack the official
  Laravel React starter kit ships with shadcn/ui — are detected from the
  `@inertiajs/react` dependency, a Laravel marker (`artisan` or
  `laravel-vite-plugin`), and a `resources/js/pages` directory (both
  casings). The scanner now reads `resources/js` source and
  `resources/css` styles, rules understand Inertia and Blade conventions
  (`<Head>` metadata, the Blade root view's language/favicon/social tags,
  `errors/404.blade.php`, Inertia's navigation progress indicator), and
  the component render graph seeds one surface per Inertia page with
  persistent `Page.layout` wrappers resolved. Composer `vendor/`
  directories are excluded from source scanning, and Blade-only or
  Livewire Laravel apps get an error that names their UI stack.

### Changed

- The JSON report schema version is now 6: `framework.adapter` accepts
  `laravel-inertia-react` and `versions` includes `inertia` and `laravel`.
  The GitHub Action (which reads `score` and `grade`) is unaffected.

## 0.2.0 - 2026-07-24

### Added

- A `tanstack-start` framework adapter (ruleset `2026.07.35`): TanStack
  Start projects are detected from the `@tanstack/react-start` dependency
  and a `src/routes` or `app/routes` directory instead of falling back to
  the generic React adapter. Framework-aware rules now understand Start
  conventions — `head()` metadata and favicon links, `notFoundComponent`,
  loader `pendingComponent` coverage, theme hydration in the root route
  shell, and document-shell checks against `__root.tsx` — and the
  component render graph seeds one surface per route file from its
  statically resolvable route options. Generated `routeTree.gen.ts` files
  are excluded from source scanning.

### Changed

- The JSON report schema version is now 5: `framework.adapter` accepts
  `tanstack-start` and `versions` includes `tanstackStart`. Consumers
  validating `schemaVersion: 4` strictly must accept the new value; the
  GitHub Action (which reads `score` and `grade`) is unaffected.

## 0.1.1 - 2026-07-23

### Added

- Local interactive scans now end with a large block-letter grade banner
  (for example `F 32/100`) rendered directly above the post-scan menu, so
  the verdict is the last thing on screen. Narrow terminals fall back to a
  single `Final grade` line; CI, piped, and plain-terminal output are
  unchanged.

## 0.1.0 - 2026-07-23

The first stable release. 0.1.0 ships the same audited content as
0.1.0-rc.7 and finalizes the release-candidate series:

- 59 deterministic rules across six weighted categories, with
  evidence-backed scoring, confidence handling, and a component-anatomy
  engine whose composition rules respect project-defined customization.
- Human, JSON, and paste-ready agent-prompt output; `--apply` launches an
  installed Claude Code, Codex CLI, or Grok Build with a private
  remediation handoff.
- An interactive post-scan menu with arrow-key selection that copies the
  agent handoff to the clipboard, prints it, launches an agent, or adds a
  version-pinned pre-commit score gate.
- `--fail-under` CI gates, a composite GitHub Action with job summaries
  and agent-ready tracked issues, and a hosted web scanner for public
  repositories.
- Stable publishes now move the npm `latest` tag; public examples pin
  exact versions.

## 0.1.0-rc.7 - 2026-07-23

### Changed

- Select post-scan menu options with the arrow keys and Enter instead of
  typed numbers, with an in-place highlighted cursor, wrap-around movement,
  vim-style j/k, number-key shortcuts, and Esc or q to keep just the score.
  The handoff option starts highlighted, so a single Enter copies the plan.
  Terminals without raw-mode support keep the numbered prompt, and all
  non-interactive surfaces are unchanged.

## 0.1.0-rc.6 - 2026-07-23

### Added

- End every interactive scan with a post-scan call to action: copy the agent
  handoff to the clipboard (printed as well), print it without copying,
  launch an installed agent, or add a pre-commit score gate — with Enter
  keeping just the score. Clipboard support uses platform utilities with an
  OSC 52 terminal fallback and degrades to printing when neither is
  available. Non-interactive, CI, `--json`, `--prompt`, and
  `--no-interactive` behavior is unchanged.

## 0.1.0-rc.5 - 2026-07-22

### Added

- Advance the bundled ruleset to `2026.07.34` (59 rules) with three advisory
  composition rules built on a shared component-anatomy engine: Select,
  DropdownMenu, and Command items composed inside their group parts,
  InputGroup composed from its own input, textarea, and addon parts, and
  Alert anatomy with at most one icon and a required title. Part discovery
  reads the project's own `components/ui` source, so user-defined anatomy
  extensions never fail, and uncertain composition across component
  boundaries is never reported.
- Add a composite GitHub Action at the repository root that runs the CLI in
  consumer CI: score and category table in the job summary, an optional
  `fail-under` score floor, and a single tracked issue embedding the
  paste-ready agent handoff.
- Add the `/rules` catalog and `/changelog` release-notes pages to the
  product site, both linked from the docs and the command menu.

### Changed

- Base the recommended agent prompt on the `--prompt` handoff so agents plan
  from fix, decide, and verify work items and surface decide items as owner
  questions before editing code.

## 0.1.0-rc.4 - 2026-07-22

### Added

- Advance the bundled ruleset to `2026.07.33` (56 rules) and add a
  high-confidence shadcn Button rule that requires position-correct
  `data-icon="inline-start"` or `data-icon="inline-end"` attributes on inline
  icons and spinners while excluding icon-only controls.
- Add bounded project discovery and selection for monorepos so the web scanner
  can audit one root or nested app instead of acquiring unrelated source.
- Add optional immutable-result caching and durable queued execution for larger
  eligible web scans, with token-protected polling and no source persistence.
- Add a guided manual and AI-agent entry point to the product site.

### Changed

- Stream GitHub archives through bounded source profiles, retain only
  scan-relevant inputs, and support sparse acquisition for small selected
  manifests.
- Redesign the repository and npm READMEs around CLI workflows, deterministic
  guarantees, CI usage, and agent handoff.
- Make the versioned agent-audit prompt the recommended documentation path.

### Fixed

- Bundle the hosted scanner worker into production traces for Vercel.
- Resolve GitHub branch and tag revisions to immutable raw commit SHAs before
  archive acquisition while preserving stable errors.
- Ignore irrelevant assets when applying retained-source limits and report the
  exact failed counter, configured threshold, observed value, and affected path.
- Keep package-manager selection local to each documentation code block so
  changing one example no longer changes every example on the page.
- Generate Next.js route types before the standalone TypeScript gate so fresh
  checkouts can resolve typed route-handler contexts.
- Keep the shadcn authoring CLI out of the production dependency graph and pin
  patched `sharp` 0.35.3 for the Next.js image runtime.
- Exclude worktree metadata and contribution docs from scanner production
  traces.
- Prevent responsive command-menu width changes from animating through
  overflowing intermediate layouts.

## 0.1.0-rc.3 - 2026-07-21

### Added

- Add a width-aware terminal score bar with deterministic, color-free-by-default
  output for CI and redirected streams.
- Add interactive post-scan actions and `--apply --agent <provider>` for
  validating and launching Claude Code, Codex CLI, or Grok Build installations
  with a private neutral remediation prompt.
- Add confirmed, version-pinned pre-commit score gates through the post-scan
  menu and `shadscan setup --pre-commit`, with safe POSIX-native-hook updates
  plus manual plans for hook managers, other interpreters, and complex hooks.

### Changed

- Correlate navigation landmarks through a bounded component render graph that
  preserves route surfaces, repeated instances, child projection, responsive
  visibility, and mutually exclusive branches without executing application
  code.
- Detect Next.js projects containing both App Router and Pages Router trees,
  audit both root shells and route-boundary families, and report them through
  the explicit `next-hybrid-router` adapter.
- Publish agent guidance at the versioned `/agent/v1.md` contract, retain
  `/agent.md` only as a mutable latest alias, and define fetched guidance as
  untrusted reference material rather than execution authority.
- Pack the npm artifact once, smoke-test that exact tarball, verify its SHA-512,
  and submit the same bytes to staged publishing.
- Advance agent prompts to version 5, include selected-project context, and
  distinguish immutable Git revisions from archive-byte snapshot digests.

### Fixed

- Scope label, control, and error-description ID correlation to the nearest
  component owner so unrelated functions in one source file cannot satisfy one
  another's accessibility checks.
- Compare packed CLI report schemas with the installed package's exported
  schema version instead of a stale duplicated smoke-test literal.
- Move hosted TypeScript parsing and rule evaluation into disposable,
  resource-limited workers that are terminated on request abort, contain parser
  stack failures, and receive no deployment secrets in their environment.
- Bound each hosted process to two active scans and reject excess work without
  queueing or consuming quota, using a retryable `SCAN_BUSY` contract.
- Bound distributed rate-limit calls with PostgreSQL lock and statement
  timeouts plus an abortable Neon transport deadline.
- Align development rate limiting with production's epoch-based sliding windows
  and atomic multi-rule quota consumption.
- Scan eligible React files at the project root, expose source coverage in the
  report contract, and prevent `--fail-under` from certifying partial scans.
- Use locale-independent code-unit ordering throughout reports and prompts so
  deterministic output remains byte-stable across runtime locales.
- Keep product decisions and confirmed fixes in separate agent work items so a
  grouped handoff never turns an optional decision into a mandatory pass gate.
- Discover package managers from bounded monorepo roots, recognize `bun.lock`,
  and target the selected application in generated scan and project-gate
  commands.
- Confine every TypeScript config and module resolver used by hosted audits to
  the materialized source, including inherited configs, directory globs, and
  symlinked paths.
- Download public GitHub archives without the server token, closing the
  visibility-change window, and preserve the documented GitHub timeout error
  across extraction and project-root validation.
- Reject API key IDs that resolve only through JavaScript object prototypes,
  preserving the stable unauthorized response for malformed credentials.
- Restrict agent handoff verification gates to bounded, shell-safe package
  script names so untrusted manifests cannot inject executable instructions or
  unbounded command output.
- Confine hosted TypeScript config loading and shadcn alias probes to the
  materialized repository while preserving aliases across selected monorepo
  subdirectories.
- Require dark-mode and bare-key shortcuts to prove complete, exiting guards
  for inputs, textareas, selects, and contenteditable targets; unrelated target
  names and partial guards no longer earn safe-hotkey credit.
- Preserve render-graph uncertainty across Vite aliases, Next.js route surfaces,
  component composition, and bounded export resolution.
- Handle nullable Next.js `usePathname` values during production builds.

## 0.1.0-rc.2 - 2026-07-21

### Added

- Added complete Next.js Pages Router discovery and rule coverage, including
  `_app`, `_document`, route-level loading, error, not-found, metadata, theme,
  toast, and mounted-component analysis.
- Added CLI-first product documentation for output formats, category scopes,
  score thresholds, project paths, agent prompts, and AI-agent commit usage.

### Changed

- Advanced agent prompts to version 3, included namespaced test gates, and
  required agents to inspect and receive authorization for repository-owned
  scripts before execution.
- Aligned release tooling on Node.js 24 and pnpm 11 while preserving and
  directly testing the published CLI's Node.js 18 runtime contract.
- Built the CLI once per CI job while keeping local verification commands
  self-contained against fresh distributable output.

### Fixed

- Bundled the CLI argument parser so clean consumer installs no longer depend
  on Commander's expired historical npm registry signing key while preserving
  Node 18 support.
- Kept Yarn's JSON command machine-readable with quiet dependency resolution
  and standardized Bun examples on the package's Node shebang.
- Corrected the downloadable agent skill to use the published scoped package.
- Required command-menu and shortcut findings to resolve to mounted application
  surfaces instead of awarding credit for orphaned components.
- Reported the exact hotkey evidence that satisfied command-menu and theme
  rules, and recognized equivalent lowercase and optional-chain shortcut
  syntax without accepting unsafe typing-target handlers.
- Returned complete Pages Router reports from the web scanner and aligned the
  hosted prompt contract with prompt version 3.
- Made hosted scan quota consumption atomic, enforced one end-to-end deadline,
  classified empty GitHub archives correctly, and rejected conflicting archive
  path shapes as stable nonretryable source errors.
- Separated migration and runtime database roles, preserving least-privilege
  access to the production rate-limit function.

### Security

- Removed original TypeScript source content from published source maps and
  pinned every privileged GitHub Actions dependency to an immutable commit.
- Kept private repository metadata out of public website surfaces and corrected
  the privacy policy to match the hosted scanner's operational telemetry.

## 0.1.0-rc.1 - 2026-07-20

### Added

- Deterministic audits across 55 rules and six weighted categories.
- Human, JSON, and paste-ready agent prompt output.
- Project-path scanning for Next App Router, Vite React, and generic React apps.
- Evidence-backed scoring, confidence, remediation, and agent actionables.
- Optional score thresholds for CI.
- Hosted scan API with authenticated GitHub and sanitized snapshot sources.
- MIT licensing for the publishable CLI package.

### Changed

- The public npm distribution now uses `@shadscan/cli` while preserving
  `shadscan` as the installed executable and product name.
- Adopted the shadscan scan-frame and shadcn-slash mark across the install
  screen, repository scanner, social preview, and browser icon.
- Agent handoffs now group related findings into `fix`, `decide`, and `verify`
  work items, include discovered project gates and a version-pinned rerun
  command, and allow verified-no-change outcomes for score-neutral advisories.
- Audit reports use schema version 3 and paste-ready prompts use version 2.

### Fixed

- Empty-state checks now limit mapped collections to rendered surfaces and
  ignore chart transforms, SVG mark generation, and tooltip internals; heading
  checks treat separate component returns as mutually exclusive branches; and
  accessible-name checks resolve labels from local static mapped configuration.
- Browser contrast and mobile-overflow advisories now exclude Next route
  handlers, Pages API routes, and generated metadata images from page evidence.
- Empty-state checks now require actual query calls or mapped collection data,
  avoiding false failures from `nuqs` URL state, static table markup, and pages
  whose data-table component owns the empty-state branch.
- Reduced-motion checks now ignore stylesheet import names until application
  source actually uses an animation, transition, keyframe, or motion component.
- Shadcn wildcard aliases now validate their configured mapping roots without
  requiring unused destination directories such as `@/hooks` to exist yet.
- Async-action checks now recognize parenthesized pending-state branches and
  loading feedback supplied by `toast.promise`.
- Metadata completeness checks now treat object spreads as unknown field sources
  and honor later field overrides instead of reporting spread fields missing.
- Command-menu checks now recognize complete, mounted Fumadocs search dialogs
  and the provider's default Cmd/Ctrl+K shortcut, while excluding standalone
  `Command` comboboxes from app-level command-menu credit.
- Mobile-navigation checks now recognize explicit always-visible small-screen
  layouts and mounted shadcn Sidebar runtimes whose mobile Sheet has an app-level
  trigger.
- Focus-outline checks now inspect actual JSX focus targets, avoiding false
  failures on non-focusable popup containers such as hover-card content.
- Form-label checks now correlate matching dynamic `id`/`htmlFor` expressions,
  recognize `FieldLabel`, and ignore generated prop-forwarding input wrappers.
- Link-name checks now ignore generated native-anchor wrappers that forward their
  accessible content and attributes from rendered call sites.
- Semantic-interaction checks now recognize generated input-group addons whose
  click handler only delegates focus to the sibling form control.
- Dialog-name checks now correlate titles and content placed as siblings beneath
  the same dialog, sheet, alert-dialog, or composite dialog root.
- Not-found recovery checks now follow rendered local components through project
  TypeScript path aliases instead of stopping at the route file.
- Mobile-overflow checks now ignore sub-320px widths and fixed widths introduced
  only at min-width breakpoints while retaining max-width risks.
- Personal-data autocomplete checks now distinguish person-name fields from
  product, project, package, repository, and other object-name inputs.
- Heading-order checks now stop at MDX and Markdown composition boundaries,
  where rendered content can supply intermediate heading levels.
- Destructive-action advisories now require a native action or a custom control
  wired with a handler or submit semantics, and correlate confirmation within
  the same component flow; overflow advisories
  now inspect only layout classes, inline styles, and CSS declarations while
  respecting local overflow containment.
- Form label checks now ignore generated prop-forwarding primitives and report
  unlabeled `Input`/`Textarea` usage at rendered call sites, including shadcn
  `FormItem` and `FormLabel` composition.
- Navigation checks now recognize correlated custom mobile panels and compare
  landmark names only when responsive visibility allows them to coexist.
- Next metadata checks now honor root-to-leaf inheritance, and loading checks
  target runtime-dynamic routes instead of every async page or event handler.
- Toast setup checks now recognize mounted local wrappers backed by the
  `radix-ui` Toast export while continuing to reject placeholder toasters.
- Theme shortcut and global hotkey checks now recognize verified local
  typing-target guard predicates instead of reporting safe shortcuts as missing.

### Security

- Read-only local scanning with no source upload, telemetry, install script, or
  AI dependency.
- Archive extraction limits, source timeouts, authentication, and rate limits
  for the hosted API.

## 0.0.1

- Scaffolded the `shadscan` CLI package.
- Added project discovery for Next App Router, Vite React, and generic React apps.
- Added weighted scoring, confidence handling, JSON output, and `--fail-under`.
- Added first high-confidence rules for shadcn config, theme, metadata, favicon,
  route boundaries, and toast setup.
- Added AST-based accessibility checks for icon buttons, semantic interaction,
  form labels, and dialog titles.
- Added human report rendering with local roast copy and neutral CI/JSON output.
- Replaced the starter site with the shadscan product and dogfood page.
