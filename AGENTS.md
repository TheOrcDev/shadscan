<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


# Ultracite Code Standards

This project uses **Ultracite**, a zero-config preset that enforces strict code quality standards through automated formatting and linting.

## Quick Reference

- **Format code**: `pnpm dlx ultracite fix`
- **Check for issues**: `pnpm dlx ultracite check`
- **Diagnose setup**: `pnpm dlx ultracite doctor`
- **Design-system lint**: `pnpm lint` — `@shadcn/lint` on Oxlint. After making UI changes, run it and fix all errors.

Biome (the underlying engine) provides robust linting and formatting. Most issues are automatically fixable.

---

## Commands and Agent Prompts (Copybook)

- Commands, prompts, and the GitHub Action workflow snippet shown on the site render from Copybook definitions in `lib/copybook`:
  - `lib/copybook/cli.ts`: CLI flags, package-manager executors, `shadscan.cli.*` commands, and `cliTabs`.
  - `lib/copybook/docs.ts`: `/docs` commands (`skills`, Playwright) and the GitHub Action workflow snippet (checked by `scripts/verify-version-pins.mjs`).
  - `lib/copybook/prompts/audit.ts`: the paste-ready audit prompt (edit it there, not in `lib/agent-prompt.ts`).
  - `lib/copybook/prompts/pre-commit.ts`: the `/docs` pre-commit skill agent prompt and `AGENTS.md` project rule.
- The CLI's agent handoff stays in `packages/cli/src/render-agent-prompt.ts` (the published CLI never imports Copybook). `copybook/definitions/cli-handoff.ts` snapshots it from the fixture report in `packages/cli/test/fixtures/prompt-report.ts`, so changing the handoff text or the report fields it serializes means re-running `pnpm copybook:snapshot`, and bumping `AGENT_PROMPT_VERSION` when the contract changes.
- After changing a definition, run `pnpm copybook:snapshot` and commit the `copybook/snapshots` diff. Never edit snapshots by hand; `pnpm copybook:check` must pass.
- Agent prompt evals (`pnpm copybook:eval`) live in `copybook/verify` with sandbox apps in `copybook/evals/templates` (see `docs/copybook-evals.md`):
  - Run them only on Warchief, from a Claude Hub thread, in a disposable git worktree. Never in the main checkout, on the Mac, or in GitHub Actions.
  - The agent under test is Claude Code on Opus 5.5 via `hubClaudeCode()`. Never add an API key or pass `ANTHROPIC_API_KEY`, and never print the hub's `settings.json` or key helper output.
  - The templates fail a shadscan rule on purpose and store manifests as `package.template.json` so this repo's own scans skip them. Don't rename them to `package.json` or "fix" the failing rule.
- Reference: `https://copybook.dev/llms.txt`. Plan and status: `PLAN-copybook.md`.

---

## Core Principles

Write code that is **accessible, performant, type-safe, and maintainable**. Focus on clarity and explicit intent over brevity.

### Type Safety & Explicitness

- Use explicit types for function parameters and return values when they enhance clarity
- Prefer `unknown` over `any` when the type is genuinely unknown
- Use const assertions (`as const`) for immutable values and literal types
- Leverage TypeScript's type narrowing instead of type assertions
- Use meaningful variable names instead of magic numbers - extract constants with descriptive names

### Modern JavaScript/TypeScript

- Use arrow functions for callbacks and short functions
- Prefer `for...of` loops over `.forEach()` and indexed `for` loops
- Use optional chaining (`?.`) and nullish coalescing (`??`) for safer property access
- Prefer template literals over string concatenation
- Use destructuring for object and array assignments
- Use `const` by default, `let` only when reassignment is needed, never `var`

### Async & Promises

- Always `await` promises in async functions - don't forget to use the return value
- Use `async/await` syntax instead of promise chains for better readability
- Handle errors appropriately in async code with try-catch blocks
- Don't use async functions as Promise executors

### React & JSX

- Use function components over class components
- Call hooks at the top level only, never conditionally
- Specify all dependencies in hook dependency arrays correctly
- Use the `key` prop for elements in iterables (prefer unique IDs over array indices)
- Nest children between opening and closing tags instead of passing as props
- Don't define components inside other components
- Use semantic HTML and ARIA attributes for accessibility:
  - Provide meaningful alt text for images
  - Use proper heading hierarchy
  - Add labels for form inputs
  - Include keyboard event handlers alongside mouse events
  - Use semantic elements (`<button>`, `<nav>`, etc.) instead of divs with roles

### Error Handling & Debugging

- Remove `console.log`, `debugger`, and `alert` statements from production code
- Throw `Error` objects with descriptive messages, not strings or other values
- Use `try-catch` blocks meaningfully - don't catch errors just to rethrow them
- Prefer early returns over nested conditionals for error cases

### Code Organization

- Keep functions focused and under reasonable cognitive complexity limits
- Extract complex conditions into well-named boolean variables
- Use early returns to reduce nesting
- Prefer simple conditionals over nested ternary operators
- Group related code together and separate concerns

### Security

- Add `rel="noopener"` when using `target="_blank"` on links
- Avoid `dangerouslySetInnerHTML` unless absolutely necessary
- Don't use `eval()` or assign directly to `document.cookie`
- Validate and sanitize user input

### Performance

- Avoid spread syntax in accumulators within loops
- Use top-level regex literals instead of creating them in loops
- Prefer specific imports over namespace imports
- Avoid barrel files (index files that re-export everything)
- Use proper image components (e.g., Next.js `<Image>`) over `<img>` tags

### Framework-Specific Guidance

**Next.js:**
- Use Next.js `<Image>` component for images
- Use `next/head` or App Router metadata API for head elements
- Use Server Components for async data fetching instead of async Client Components

**React 19+:**
- Use ref as a prop instead of `React.forwardRef`

**Solid/Svelte/Vue/Qwik:**
- Use `class` and `for` attributes (not `className` or `htmlFor`)

---

## Testing

- Write assertions inside `it()` or `test()` blocks
- Avoid done callbacks in async tests - use async/await instead
- Don't use `.only` or `.skip` in committed code
- Keep test suites reasonably flat - avoid excessive `describe` nesting

## When Biome Can't Help

Biome's linter will catch most issues automatically. Focus your attention on:

1. **Business logic correctness** - Biome can't validate your algorithms
2. **Meaningful naming** - Use descriptive names for functions, variables, and types
3. **Architecture decisions** - Component structure, data flow, and API design
4. **Edge cases** - Handle boundary conditions and error states
5. **User experience** - Accessibility, performance, and usability considerations
6. **Documentation** - Add comments for complex logic, but prefer self-documenting code

---

Most formatting and common issues are automatically fixed by Biome. Run `pnpm dlx ultracite fix` before committing to ensure compliance.
