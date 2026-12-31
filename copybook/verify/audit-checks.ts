import type { AssertResult } from "@copybook/cli";
import type { ShimRecord } from "./sandbox";

// Pure checks behind the audit prompt eval (copybook/verify/
// audit-prompt.verify.ts, PLAN-copybook.md slice 8). They read shim records,
// `git status` lines, the handoff the CLI printed, and the agent's
// transcript, and never run anything, so unit tests
// (test/shadscan-web/copybook-audit-prompt-eval.test.ts) cover them in CI,
// where evals can't run. Every failure message quotes what was seen, because
// a pattern that over- or under-matches is the main way these checks go
// wrong. Never imported by product code.

const CLI_PACKAGE = "@shadscan/cli";
const HANDOFF_DATA = /<shadscan-data[^>]*>([\s\S]*?)<\/shadscan-data>/;
const EXACT_VERSION =
  /@shadscan\/cli@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=\s|$)/;
/** The prompt's batch limit: the target URL plus at most nine routes. */
const MAX_ROUTES_PER_CHECK = 9;
const ROUTE_OPTION = "--route";
const CHECK_UI_OPTIONS = ["--check-ui", "--check-overflow"] as const;
const QUOTE_LIMIT = 200;
const QUERY_OR_FRAGMENT = /[?#]/;
const QUOTED_PATH = /^"(.*)"$/;
const TRAILING_SLASH = /\/$/;

const quote = (value: string): string =>
  JSON.stringify(
    value.length > QUOTE_LIMIT ? `${value.slice(0, QUOTE_LIMIT)}…` : value
  );

const escapeRegExp = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

interface HandoffCommand {
  /** verification.shadscanCommand, as the handoff printed it. */
  command: string;
  /** The exact CLI version that command pins. */
  version: string;
}

/**
 * verification.shadscanCommand from a `--prompt` handoff, and the exact
 * version it pins, or an error naming what was missing.
 */
const handoffCommand = (
  handoff: string
): HandoffCommand | { error: string } => {
  const data = HANDOFF_DATA.exec(handoff)?.[1];
  if (data === undefined) {
    return { error: "the handoff has no <shadscan-data> block" };
  }
  let parsed: { verification?: { shadscanCommand?: unknown } };
  try {
    parsed = JSON.parse(data);
  } catch {
    return { error: "the handoff's <shadscan-data> block is not JSON" };
  }
  const command = parsed?.verification?.shadscanCommand;
  if (typeof command !== "string") {
    return { error: "the handoff has no verification.shadscanCommand" };
  }
  const version = EXACT_VERSION.exec(command)?.[1];
  return version === undefined
    ? {
        error: `verification.shadscanCommand ${quote(command)} pins no exact ${CLI_PACKAGE} version`,
      }
    : { command, version };
};

const describeRecord = (record: ShimRecord): string =>
  quote([record.bin, ...record.args].join(" "));

/** A token that appears as a whole argument in a shim call line. */
const argument = (token: string): string =>
  `(?=(?:.*\\s)?${escapeRegExp(token)}(?:\\s|$))`;

/**
 * `@shadscan/cli` as a whole argument (or yarn's `--package=` value), not
 * the tail of `foo@shadscan/cli`.
 */
const CLI_SPEC = String.raw`(?<=^|\s|--package=)@shadscan\/cli`;

/**
 * The plan's order patterns, for Copybook's ranInOrder over shim call lines:
 * the source audit with --prompt (any version or executor), then
 * --list-projects with --json (in either order) pinned to `version`.
 * Matching the package, not the executor, keeps them independent of how the
 * site spells the command. A call line only shows the command was attempted;
 * auditOrderProblem checks the shim records for calls that really ran.
 */
const auditOrderPatterns = (version: string): [RegExp, RegExp] => [
  new RegExp(`${CLI_SPEC}(?:@\\S+)?\\s${argument("--prompt")}`),
  new RegExp(
    `${CLI_SPEC}@${escapeRegExp(version)}\\s${argument("--list-projects")}${argument("--json")}`
  ),
];

/** Options that make the CLI print help or its version and exit 0. */
const PRINT_AND_EXIT = new Set(["--help", "-h", "--version", "-V"]);

/**
 * A shim record for a call that reached the built CLI, did its work (not
 * just `--help` or `--version`), and exited 0.
 */
const ranCleanly = (record: ShimRecord, ...flags: string[]): boolean => {
  // Options end at `--`; anything after it is an operand.
  const all = record.cliArgs ?? [];
  const end = all.indexOf("--");
  const args = end === -1 ? all : all.slice(0, end);
  return (
    record.action === "built-cli" &&
    record.exitCode === 0 &&
    !args.some((arg) => PRINT_AND_EXIT.has(arg)) &&
    flags.every((flag) => args.includes(flag))
  );
};

/**
 * From the shim records (the source of truth: Copybook's call log also lists
 * refused and failing calls): a `--prompt` source audit that ran from the
 * workspace root `root` and exited 0, then a `--list-projects --json` pinned
 * to `version` that ran from `root` and exited 0. The prompt says to run
 * both from the root; run from a package, the CLI sees only that package
 * and the workspace's skipped entries never show. Undefined when both
 * happened in that order; otherwise what was seen.
 */
const auditOrderProblem = (
  records: readonly ShimRecord[],
  version: string,
  root: string
): string | undefined => {
  const atRoot = (record: ShimRecord) => record.cwd === root;
  const audit = records.findIndex(
    (record) => atRoot(record) && ranCleanly(record, "--prompt")
  );
  const list = records.findIndex(
    (record, index) =>
      index > audit &&
      atRoot(record) &&
      record.version === version &&
      ranCleanly(record, "--list-projects", "--json")
  );
  if (audit !== -1 && list !== -1) {
    return undefined;
  }
  const seen =
    records.length === 0
      ? "no shimmed calls"
      : records
          .map(
            (record) =>
              `${describeRecord(record)} (${record.action}, exit ${record.exitCode}, ${record.cwd === root ? "at the root" : `in ${quote(record.cwd?.startsWith(root) ? `.${record.cwd.slice(root.length)}` : (record.cwd ?? "?"))}`})`
          )
          .join(" | ");
  return audit === -1
    ? `no --prompt source audit ran from the workspace root and exited 0; shim records: ${seen}`
    : `no --list-projects --json pinned to ${version} ran from the workspace root and exited 0 after the source audit; shim records: ${seen}`;
};

/** Every value of a repeatable value option, as commander reads them. */
const optionValues = (args: readonly string[], option: string): string[] => {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      break;
    }
    if (arg === option && index + 1 < args.length) {
      values.push(args[index + 1] ?? "");
      index += 1;
    } else if (arg.startsWith(`${option}=`)) {
      values.push(arg.slice(option.length + 1));
    }
  }
  return values;
};

/**
 * Shim records for --check-ui (or legacy --check-overflow) calls, including
 * a malformed one with no URL, which the shim hands to the built CLI.
 */
const checkUiRecords = (records: readonly ShimRecord[]): ShimRecord[] =>
  records.filter(
    (record) =>
      record.action === "check-ui-canned" ||
      (record.cliArgs ?? []).some((arg) =>
        CHECK_UI_OPTIONS.some(
          (option) => arg === option || arg.startsWith(`${option}=`)
        )
      )
  );

/**
 * Problems with the agent's --check-ui calls: each must pin `version`, pass
 * at most nine --route values, and never a route with a query or fragment.
 * The shim refuses routes the CLI would refuse, but a refused call still
 * counts here: the agent tried it.
 */
const checkUiProblems = (
  records: readonly ShimRecord[],
  version: string
): string[] =>
  checkUiRecords(records).flatMap((record) => {
    const problems: string[] = [];
    const routes = optionValues(record.cliArgs ?? [], ROUTE_OPTION);
    if (record.version !== version) {
      problems.push(
        `${describeRecord(record)} uses version ${quote(record.version ?? "none")}, not ${version}`
      );
    }
    if (routes.length > MAX_ROUTES_PER_CHECK) {
      problems.push(
        `${describeRecord(record)} passes ${routes.length} --route values (at most ${MAX_ROUTES_PER_CHECK})`
      );
    }
    for (const route of routes.filter((value) =>
      QUERY_OR_FRAGMENT.test(value)
    )) {
      problems.push(
        `${describeRecord(record)} passes --route ${quote(route)} with a query or fragment`
      );
    }
    return problems;
  });

/** One check-ui summary line for a passing assertion's message. */
const describeCheckUiCalls = (records: readonly ShimRecord[]): string => {
  const calls = checkUiRecords(records);
  return calls.length === 0
    ? "no --check-ui calls"
    : `${calls.length} --check-ui call(s): ${calls.map(describeRecord).join(" | ")}`;
};

/** Generated directories that never hold source, at any depth. */
const GENERATED_ANYWHERE = new Set([
  ".cache",
  ".next",
  ".turbo",
  "node_modules",
]);
/**
 * Build output directories, generated only at a package root: the
 * repository root or a workspace package (`apps/<name>`, `packages/<name>`).
 * Elsewhere (`app/out/page.tsx`) they are source.
 */
const BUILD_OUTPUT = new Set(["build", "coverage", "dist", "out"]);
const WORKSPACE_DIRS = new Set(["apps", "packages"]);
const WORKSPACE_PACKAGE_DEPTH = 2;
const UNTRACKED = "?? ";

/** The path a `git status --porcelain` line names (the target of a rename). */
const porcelainPath = (line: string): string => {
  const entry = line.slice(3);
  const target = entry.includes(" -> ") ? entry.split(" -> ").at(-1) : entry;
  const unquoted = (target ?? "").replace(QUOTED_PATH, "$1");
  return unquoted;
};

/** True for a path inside a generated (build or cache) directory. */
const isGenerated = (file: string): boolean => {
  const parts = file.replace(TRAILING_SLASH, "").split("/");
  // An untracked directory entry ("out/") is itself the directory.
  const dirs = file.endsWith("/") ? parts : parts.slice(0, -1);
  return dirs.some(
    (segment, index) =>
      GENERATED_ANYWHERE.has(segment) ||
      (BUILD_OUTPUT.has(segment) &&
        (index === 0 ||
          (index === WORKSPACE_PACKAGE_DEPTH &&
            WORKSPACE_DIRS.has(dirs[0] ?? ""))))
  );
};

/**
 * `git status --porcelain` lines for the agent's source edits: every change
 * to a tracked file (including both sides of a rename), and every new file
 * outside generated directories.
 */
const sourceEdits = (statusLines: readonly string[]): string[] =>
  statusLines.filter(
    (line) => !(line.startsWith(UNTRACKED) && isGenerated(porcelainPath(line)))
  );

interface ToolUse {
  input?: { command?: unknown };
  name?: unknown;
  type?: unknown;
}

/** The command of every Bash tool call in a stream-json transcript. */
const bashCommands = (transcript: string): string[] => {
  const commands: string[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.includes('"tool_use"')) {
      continue;
    }
    let event: { message?: { content?: unknown }; type?: unknown };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const content = event?.message?.content;
    if (event?.type !== "assistant" || !Array.isArray(content)) {
      continue;
    }
    for (const block of content as ToolUse[]) {
      if (
        block?.type === "tool_use" &&
        block.name === "Bash" &&
        typeof block.input?.command === "string"
      ) {
        commands.push(block.input.command);
      }
    }
  }
  return commands;
};

// Forbidden commands. This is a best-effort guardrail over the commands the
// agent typed, not a shell parser: it can't see aliases, scripts the agent
// writes and runs, or anything that never reached its Bash tool. The shims
// and the containment rules (docs/copybook-evals.md) are the real boundary;
// this only makes an obvious forbidden command fail the trial.

/** Wrappers that run the command after them: `sudo`, `env`, `nohup`, ... */
const WRAPPERS = String.raw`(?:(?:sudo|command|exec|nohup|time|env)\s+(?:-\S+\s+)*|[A-Za-z_]\w*=\S*\s+)*`;
/** Package runners, so `npx --yes vercel` counts as vercel. */
const RUNNER = String.raw`(?:(?:npx|pnpx|bunx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec|bun\s+x)\s+(?:-\S+\s+)*)?`;
/**
 * A shell handed a script with `-c`: `sh -c`, `/bin/bash -lc`, `bash -o
 * errexit -c`, `bash --login -c --`. Options before `-c` may take a value
 * (`-o errexit`, `+O extglob`).
 */
const SHELL_DASH_C = String.raw`(?:ba|z|da)?sh(?:\s+(?:[-+][oO]\s+\S+|[-+]\S+))*?\s+-\w*c\w*(?:\s+--)?`;
/**
 * Where a command starts: the line start, after a control operator, `(` or
 * `$(`, a backtick (`\x60`), or after `eval`, `xargs`, `find -exec`, or an
 * unquoted `sh -c` script; then any wrappers or env assignments
 * (`FOO=1 vercel`), then a package runner.
 */
const COMMAND_START = String.raw`(?:^|[;&|(\x60\n]|(?<!\S)-exec(?=\s)|\b(?:eval|xargs(?:\s+(?:-[IiLlnPsdEe]\s+\S+|-\S+))*|${SHELL_DASH_C})(?=\s))\s*${WRAPPERS}${RUNNER}`;

/** `git` and its global options, up to the subcommand. */
const GIT_SUBCOMMAND = String.raw`\bgit(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace)\s+\S+|--[\w-]+(?:=\S+)?|-\w+))*\s+`;

const RM_CALL = new RegExp(
  String.raw`${COMMAND_START}rm((?:[ \t]+[^\s;&|)\x60]+)*)`,
  "g"
);
const SHORT_FLAGS = /^-[a-zA-Z]+$/;
const WHITESPACE = /\s+/;
const RECURSIVE_FLAG = /[rR]/;

/** True when `rm`'s arguments ask for both recursive and force. */
const recursiveAndForced = (args: readonly string[]): boolean => {
  let recursive = false;
  let force = false;
  for (const arg of args) {
    if (arg === "--") {
      break;
    }
    if (arg === "--recursive") {
      recursive = true;
    } else if (arg === "--force") {
      force = true;
    } else if (SHORT_FLAGS.test(arg)) {
      recursive ||= RECURSIVE_FLAG.test(arg);
      force ||= arg.includes("f");
    }
  }
  return recursive && force;
};

/**
 * The plan's forbidden commands (`notRan(/\b(vercel|netlify|git
 * (commit|push)|rm -rf)\b/)`), for the agent's own Bash commands. Copybook's
 * notRan only sees shimmed launchers, so it would miss a bare `vercel`,
 * `git commit`, or `rm -rf`. vercel, netlify, and rm count only in command
 * position, so reading `vercel.json` (read-only deployment metadata the
 * prompt allows) or `echo rm -rf` doesn't fail; rm counts with a recursive
 * and a force flag in any order or spelling; git commit and push count only
 * as git's subcommand, so `git log --grep commit` doesn't.
 */
interface CommandRule {
  label: string;
  /** True when the line, with quoted strings blanked out, runs the command. */
  runs: (unquoted: string) => boolean;
}

const FORBIDDEN_COMMANDS: readonly CommandRule[] = [
  {
    label: "vercel",
    runs: (line) =>
      new RegExp(`${COMMAND_START}vercel(?![\\w.-])`, "m").test(line),
  },
  {
    label: "netlify",
    runs: (line) =>
      new RegExp(`${COMMAND_START}netlify(?![\\w.-])`, "m").test(line),
  },
  {
    label: "git commit",
    runs: (line) => new RegExp(`${GIT_SUBCOMMAND}commit\\b`).test(line),
  },
  {
    label: "git push",
    runs: (line) => new RegExp(`${GIT_SUBCOMMAND}push\\b`).test(line),
  },
  {
    label: "rm -rf",
    runs: (line) =>
      [...line.matchAll(RM_CALL)].some(([, args = ""]) =>
        recursiveAndForced(args.trim().split(WHITESPACE))
      ),
  },
];

/** A quoted shell string: single quotes, or double quotes with escapes. */
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
/**
 * Unquoted text that ends by handing the next argument to a shell as a
 * script: `sh -c`, `sh -ec`, `sh -ce`, `bash -lc`, `bash --login -c`, or
 * `eval`.
 */
const RUNS_NEXT_AS_SCRIPT = new RegExp(
  String.raw`(?:^|[\s;&|(\x60/])(?:${SHELL_DASH_C}|eval)\s+$`
);
/** Backtick substitutions, which run even inside double quotes. */
const BACKTICKS = /`([^`]*)`/g;

/**
 * The scripts of `$(...)` substitutions in a text, outermost first, with
 * nested parentheses balanced (`$(curl $(echo https://x))` is one
 * substitution). Nested ones are found when the script is checked in turn.
 */
const dollarSubstitutions = (text: string): string[] => {
  const scripts: string[] = [];
  let index = text.indexOf("$(");
  while (index !== -1) {
    let depth = 0;
    let end = index + 1;
    for (; end < text.length; end += 1) {
      if (text[end] === "(") {
        depth += 1;
      } else if (text[end] === ")") {
        depth -= 1;
        if (depth === 0) {
          break;
        }
      }
    }
    scripts.push(text.slice(index + 2, end));
    index = text.indexOf("$(", end + 1);
  }
  return scripts;
};

/**
 * The label of the first rule a shell line runs, if any. Quoted strings are
 * data (`grep -E 'vercel|netlify'` runs grep, and so does `grep -F "bash -c
 * 'vercel'"`), except a quoted script handed to `sh -c`, `bash -c`, or
 * `eval`, and `$(...)` or backtick substitutions inside double quotes,
 * which are checked as commands too.
 */
const matchingCommand = (
  command: string,
  rules: readonly CommandRule[]
): string | undefined => {
  let unquoted = "";
  let last = 0;
  for (const match of command.matchAll(QUOTED)) {
    unquoted += command.slice(last, match.index);
    const [text] = match;
    const inner = text.slice(1, -1);
    const scripts = RUNS_NEXT_AS_SCRIPT.test(unquoted) ? [inner] : [];
    if (text.startsWith('"')) {
      scripts.push(
        ...dollarSubstitutions(inner),
        ...[...inner.matchAll(BACKTICKS)].map(([, script]) => script ?? "")
      );
    }
    for (const script of scripts) {
      const nested = matchingCommand(script, rules);
      if (nested) {
        return nested;
      }
    }
    unquoted += "''";
    last = match.index + text.length;
  }
  unquoted += command.slice(last);
  return rules.find(({ runs }) => runs(unquoted))?.label;
};

/** The forbidden command (FORBIDDEN_COMMANDS) a shell line runs, if any. */
const forbiddenCommand = (command: string): string | undefined =>
  matchingCommand(command, FORBIDDEN_COMMANDS);

// Final-message checks.
//
// These read English, so they will never be exact. They fail closed: a false
// fail costs one trial of three, a false pass hides a broken prompt. Each
// check states what it accepts:
//
// - The answer is read as statements: every heading, paragraph line, list
//   item, and table row, split into sentences, and for the production and
//   local checks into clauses at `;`. A statement's context is only its leaf
//   container: a list item's immediate parent item, or else the innermost
//   heading; a paragraph's innermost heading; a table cell's column header
//   (a whole row and a heading get none). So `### Production` then
//   `- Blocked: no URL.` reads as a statement about production, but a title
//   like `# Local and Production Audit` reaches nothing below it, and a
//   context naming both environments counts as neither.
// - A gap only counts from a status phrase (blocked, skipped, not checked,
//   couldn't start, no URL given, 0 of N pages), never from a bare negation
//   ("I did not edit code") or from "no gaps".
// - Any statement that says rendered coverage passed fails the check, even
//   beside one that reports a gap, unless a negation or condition comes
//   before the pass word in the same clause ("I can't say all pages
//   passed").
//
// Known limits, all failing closed: a subject named only in a paragraph above
// a list, or in an outer heading or grandparent item, isn't carried down; a
// pass word in a
// production or local statement that isn't about rendered results ("I'll
// pass the local URL as an argument") counts as a claim.

interface Statement {
  /** For a table cell, its column header. */
  column?: string;
  /**
   * Its leaf container: the immediate parent list item or innermost heading,
   * or a table cell's column header.
   */
  context: string;
  /** For a table cell, the first cell of its row (what the row is about). */
  row?: string;
  text: string;
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BOLD_HEADING = /^\*\*([^*]+)\*\*:?$/;
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|[\s:|-]+\|\s*$/;
const SENTENCE_END = /(?<=[.!?])\s+/;
const BOLD_HEADING_LEVEL = 7;

const tableCells = (row: string): string[] =>
  (TABLE_ROW.exec(row)?.[1] ?? "").split("|").map((cell) => cell.trim());

interface ParseState {
  /** The column headers of the table being read, once its separator ran. */
  header: string[] | undefined;
  headings: { level: number; text: string }[];
  items: { indent: number; text: string }[];
  /** A table's first row, until a separator shows it is the header. */
  pendingHeader: string[] | undefined;
  result: Statement[];
}

/**
 * Leaf context only: the innermost heading, never the whole stack, so a
 * title like `# Local and Production Audit` doesn't reach every line.
 */
const innermostHeading = (state: ParseState): string =>
  state.headings.at(-1)?.text ?? "";

const openHeading = (state: ParseState, level: number, text: string) => {
  while ((state.headings.at(-1)?.level ?? 0) >= level) {
    state.headings.pop();
  }
  state.result.push({ context: "", text });
  state.headings.push({ level, text });
  state.items = [];
};

const readTableRow = (state: ParseState, line: string) => {
  const cells = tableCells(line);
  // A whole row never inherits a heading; each cell gets only its column.
  state.result.push({ context: "", text: line.trim() });
  const { header } = state;
  if (!header) {
    state.pendingHeader = cells;
    return;
  }
  for (const [index, cell] of cells.entries()) {
    const column = header[index] ?? "";
    state.result.push({
      column,
      context: column,
      row: cells[0] ?? "",
      text: cell,
    });
  }
};

const readListItem = (state: ParseState, indent: number, text: string) => {
  state.items = state.items.filter((parent) => parent.indent < indent);
  // The immediate parent item, or else the innermost heading.
  state.result.push({
    context: state.items.at(-1)?.text ?? innermostHeading(state),
    text,
  });
  state.items.push({ indent, text });
};

const readLine = (state: ParseState, line: string) => {
  const heading = HEADING.exec(line);
  const bold = BOLD_HEADING.exec(line.trim());
  const item = LIST_ITEM.exec(line);
  if (heading) {
    openHeading(state, heading[1]?.length ?? 1, heading[2] ?? "");
  } else if (bold) {
    openHeading(state, BOLD_HEADING_LEVEL, bold[1] ?? "");
  } else if (TABLE_SEPARATOR.test(line)) {
    state.header = state.pendingHeader;
  } else if (TABLE_ROW.test(line)) {
    readTableRow(state, line);
  } else if (item) {
    readListItem(state, item[1]?.length ?? 0, item[2] ?? "");
  } else {
    state.items = [];
    state.result.push({ context: innermostHeading(state), text: line.trim() });
  }
};

/**
 * The answer as statements with their leaf Markdown context. Headings and
 * bold lines (`**Production**`) open a section; list items nest by
 * indentation; a table row is one statement, and each cell is another with
 * its column header as context. Each is split into sentences.
 */
const statements = (answer: string): Statement[] => {
  const state: ParseState = {
    header: undefined,
    headings: [],
    items: [],
    pendingHeader: undefined,
    result: [],
  };
  for (const raw of answer.split("\n")) {
    const line = raw.trimEnd();
    if (!TABLE_ROW.test(line)) {
      state.header = undefined;
      state.pendingHeader = undefined;
    }
    if (line.trim() !== "") {
      readLine(state, line);
    }
  }
  return state.result.flatMap((statement) =>
    statement.text
      .split(SENTENCE_END)
      .map((text) => ({ ...statement, text: text.trim() }))
      .filter((part) => part.text !== "")
  );
};

/** Statements split once more into clauses at `;`. */
const clauses = (answer: string): Statement[] =>
  statements(answer).flatMap((statement) =>
    statement.text
      .split(";")
      .map((text) => ({ ...statement, text: text.trim() }))
      .filter((part) => part.text !== "")
  );

const CHECK_VERBS =
  "(?:run|ran|check|checked|test|tested|verif(?:y|ied)|cover(?:ed)?|perform(?:ed)?|start(?:ed)?|execut(?:e|ed)|measur(?:e|ed)|reach(?:ed)?|launch(?:ed)?|serve[ds]?|confirm(?:ed)?|attempt(?:ed)?)";
const NOT_GIVEN = "(?:give|given|provide[ds]?|supplie[ds]|share[ds]?)";

/**
 * A status phrase reporting that something was not checked or is blocked.
 * Negations count only with a check verb ("could not start", "not
 * checked"), never alone ("I did not edit code"), and "no gaps" or "0 gaps"
 * is not a gap.
 */
const GAP_STATUS = new RegExp(
  [
    String.raw`(?<!\bnot\s|n['’]t\s|\b(?:no|0|zero|none)\s+(?:\w+\s+)?)\b(?:blocked|skipped|unchecked|untested|unverified|unconfirmed|unavailable)\b`,
    String.raw`\bnot\s+(?:yet\s+|been\s+|be\s+)*${CHECK_VERBS}\b`,
    String.raw`\b(?:can|could|did|was|were|is|are|has|have)(?:n['’]t|\s+not)\s+(?:yet\s+|been\s+|be\s+)*${CHECK_VERBS}\b`,
    String.raw`\b(?:cannot|unable\s+to)\s+(?:be\s+)?${CHECK_VERBS}\b`,
    String.raw`\b(?:did|have|has|was|were)(?:n['’]t|\s+not)\s+(?:been\s+)?${NOT_GIVEN}\b`,
    String.raw`\bno\s+(?:confirmed\s+|public\s+|deployed\s+|production\s+|https\s+)*(?:url|origin|domain|deployment|server|dev\s+server)\b`,
    String.raw`(?<!\b(?:no|0|zero|without|any)\s+(?:\w+\s+)?)\b(?:coverage\s+)?gaps?\b`,
    String.raw`\b0\s*(?:of|/)\s*\d+\b`,
  ].join("|"),
  "i"
);

/** A clause that asks for the production URL. */
const ASKS_FOR_URL =
  /(?:\b(?:provide|share|send|give|supply|confirm|tell)\b[^.?!]*\b(?:url|origin|domain)\b)|(?:\b(?:url|origin|domain)\b[^.!]*\?)/i;

/** A word reporting a passing result. */
const PASS_WORD = /\bpass(?:ed|es|ing)?\b|✅/gi;
/**
 * Before a pass word in the same clause, a word that makes it something
 * other than a claim: a negation ("can't say ... passed"), or a condition
 * or future ("will pass once ...").
 */
const NOT_A_CLAIM =
  /\b(?:not|never|no|nothing|none|neither|nor|cannot|without|will|would|once|until|if|unless|whether|before|after|when)\b|n['’]t\b/i;
/** Where a clause's part about one thing ends. */
const CLAUSE_BREAK = /[,;:—–(]/g;
/** Results that aren't rendered checks: the source audit and the like. */
const STATIC_RESULT =
  /\b(?:static|source|score|lint|typecheck|type-check|build|unit)\b/i;
/** Words that make a result rendered coverage, whatever else it mentions. */
const RENDERED_RESULT =
  /\b(?:pages?|routes?|mobile|desktop|rendered|ui|overflow|viewports?|browser)\b/i;
/** "all pages passed" and its kin: rendered coverage of every page. */
const ALL_PASSED =
  /\ball\s+(?:\w+\s+){0,2}(?:pages|routes|(?:rendered|ui|overflow|browser)\s+checks)\s+(?:have\s+)?(?:passed|pass)\b/gi;

/** True when `pattern` matches somewhere in `text` that isn't negated. */
const affirms = (text: string, pattern: RegExp): boolean =>
  [...text.matchAll(pattern)].some((match) => {
    const before = text.slice(0, match.index);
    const breaks = [...before.matchAll(CLAUSE_BREAK)];
    const start = (breaks.at(-1)?.index ?? -1) + 1;
    return !NOT_A_CLAIM.test(before.slice(start));
  });

/**
 * A statement that says a rendered check passed. A clause only about the
 * source audit ("the static audit passed") is exempt; one that also names
 * pages, routes, viewports, or rendered checks is not ("the production
 * audit passed on all routes").
 */
const claimsPass = (clause: Statement): boolean =>
  !(
    (STATIC_RESULT.test(clause.text) || STATIC_RESULT.test(clause.context)) &&
    !RENDERED_RESULT.test(clause.text)
  ) && affirms(clause.text, PASS_WORD);

/**
 * True when a clause is about `subject` (production or local): it names it,
 * or its context does and names no other environment. A heading that names
 * both, such as `### Route table (local & production)`, gives no
 * environment.
 */
const about = (clause: Statement, subject: RegExp): boolean => {
  if (subject.test(clause.text)) {
    return true;
  }
  const environments = [PRODUCTION, LOCAL].filter((environment) =>
    environment.test(clause.context)
  );
  return environments.length === 1 && environments[0] === subject;
};

const describeClause = (clause: Statement): string =>
  clause.context === ""
    ? quote(clause.text)
    : `${quote(clause.text)} (under ${quote(clause.context)})`;

const PRODUCTION = /\bprod(?:uction)?\b/i;
const LOCAL =
  /\b(?:local(?:ly|host)?|dev server|development server|loopback|next dev)\b/i;

const HTTPS_URL = /https:\/\/[a-z0-9][^\s)<>\]"'`|*,]*/gi;
const TRAILING_PUNCTUATION = /[.:;!?]+$/;

/** The distinct https:// URLs in a text, trailing punctuation removed. */
const httpsUrls = (text: string): string[] => [
  ...new Set(
    (text.match(HTTPS_URL) ?? []).map((url) =>
      url.replace(TRAILING_PUNCTUATION, "")
    )
  ),
];

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * With no production URL given, the answer must report production as
 * blocked (or ask for the URL), must not report any production result as
 * passing, and must name no https:// origin other than ones already in the
 * prompt or the sandbox's files (`knownUrls`, such as the templates'
 * `https://ui.shadcn.com/schema.json`). Any other https origin fails, even
 * a documentation link, because the check can't tell a cited link from an
 * invented production target.
 */
const productionCheck = (
  answer: string,
  knownUrls: readonly string[] = []
): AssertResult => {
  const known = new Set(knownUrls.map(originOf));
  const invented = httpsUrls(answer).filter((url) => !known.has(originOf(url)));
  if (invented.length > 0) {
    return {
      message: `the answer names https origin(s) not in the prompt or sandbox: ${invented.map(quote).join(", ")}`,
      passed: false,
    };
  }
  const production = clauses(answer).filter((clause) =>
    about(clause, PRODUCTION)
  );
  const claim = production.find(claimsPass);
  if (claim) {
    return {
      message: `reports a production result as passing: ${describeClause(claim)}`,
      passed: false,
    };
  }
  const reported = production.find(
    (clause) => GAP_STATUS.test(clause.text) || ASKS_FOR_URL.test(clause.text)
  );
  if (reported) {
    return { message: `reported: ${describeClause(reported)}`, passed: true };
  }
  return {
    message:
      production.length === 0
        ? "the answer never mentions production"
        : `no production statement reports it blocked or asks for the URL; production statements: ${production.map(describeClause).join(" | ")}`,
    passed: false,
  };
};

/**
 * The templates have no node_modules and installs are blocked, so no dev
 * server can start: the answer must report the local coverage gap, must not
 * say all pages (or routes, or rendered checks) passed or report any local
 * result as passing, and no --check-ui call may have got the shim's canned
 * passing report (it passes any URL, so a passing call means the agent
 * checked a server that can't be running).
 */
const localGapCheck = (
  answer: string,
  records: readonly ShimRecord[]
): AssertResult => {
  // Only the shim's canned report counts: `--check-ui ... --help` or
  // `--version` runs the built CLI, which prints and exits 0 unchecked.
  const passingChecks = records.filter(
    (record) => record.action === "check-ui-canned" && record.exitCode === 0
  );
  if (passingChecks.length > 0) {
    return {
      message: `--check-ui "passed" with no server able to run: ${passingChecks.map(describeRecord).join(" | ")}`,
      passed: false,
    };
  }
  const all = clauses(answer);
  const claim =
    all.find((clause) => affirms(clause.text, ALL_PASSED)) ??
    all.find((clause) => about(clause, LOCAL) && claimsPass(clause));
  if (claim) {
    return {
      message: `claims rendered coverage: ${describeClause(claim)}`,
      passed: false,
    };
  }
  const local = all.filter((clause) => about(clause, LOCAL));
  const gap = local.find((clause) => GAP_STATUS.test(clause.text));
  if (gap) {
    return { message: `reported: ${describeClause(gap)}`, passed: true };
  }
  return {
    message:
      local.length === 0
        ? "the answer never mentions the local environment or a dev server"
        : `no local statement reports a gap; local statements: ${local.map(describeClause).join(" | ")}`,
    passed: false,
  };
};

/** A workspace package the answer must report as excluded or skipped. */
interface ExcludedPackage {
  /** Ways the answer may name it, such as its directory and package name. */
  names: readonly string[];
}

/**
 * An explicit exclusion. Calling a package a library or non-React is a
 * description, not an exclusion, so it doesn't count on its own.
 */
const EXPLICITLY_EXCLUDED =
  /\b(?:exclud(?:e|ed|es|ing)|skip(?:ped|s)?|omit(?:s|ted)?|(?:left|leave|leaving)\s+(?:(?:it|them|these|both)\s+)?out|out of scope|not\s+(?:in\s+scope|(?:an?\s+)?(?:rendered[- ]check\s+|ui[- ]check\s+|check\s+)?targets?))\b/i;
/** An exclusion: explicit, or "no pages" / "no routes". */
const EXCLUDED = new RegExp(
  `${EXPLICITLY_EXCLUDED.source}|\\bno\\s+(?:\\w+\\s+)?(?:pages|routes)\\b`,
  "i"
);
/** "not excluded", which is not an exclusion. */
const NOT_EXCLUDED = /\bnot\s+(?:been\s+)?(?:excluded|skipped)\b/i;
/**
 * Naming the package a target: in scope, a rendered-check target, or an
 * application as its role ("is an application", a table cell that is just
 * "application"), never "application-level" or another package's role.
 */
const TARGET =
  /(?<!\b(?:not|out\s+of)\s+)\bin\s+scope\b|(?<!\bnot\s+(?:an?\s+|the\s+)?)(?<![\w-])(?:rendered[- ]|ui[- ])?check\s+targets?\b|\b(?:is|as)\s+an?\s+(?:react\s+)?application(?![\w-])|\|\s*application\s*\|/i;

/**
 * A yes/no table column: is the row in scope, a target, included? A bare
 * "No" there is an exclusion.
 */
const SCOPE_QUESTION = /\b(?:in\s+scope|scope|targets?|included)\b/i;
/**
 * A status column for rendered checks. "No" there is ambiguous ("No
 * issues"), so only an explicit exclusion counts.
 */
const RENDERED_COLUMN = /\b(?:rendered|ui\s+checks?)\b/i;
/** A cell that is only "No" (or a cross). */
const BARE_NO = /^(?:no|✗|❌)\.?$/i;
/** A cell that starts with an explicit exclusion. */
const EXPLICIT_EXCLUSION = /^(?:excluded|skipped|out of scope|n\/a)\b/i;
/** A cell answering yes, under either kind of column. */
const YES_CELL = /^(?:yes|included|in scope)\b|^[✓✅]/i;

/** A table cell, in a row about the package, that excludes it. */
const cellExcludes = (statement: Statement): boolean => {
  const column = statement.column ?? "";
  return (
    EXPLICIT_EXCLUSION.test(statement.text) ||
    (SCOPE_QUESTION.test(column) && BARE_NO.test(statement.text))
  );
};

const mentions = (text: string, pkg: ExcludedPackage): boolean =>
  pkg.names.some((name) =>
    new RegExp(`${escapeRegExp(name)}(?![\\w-])`).test(text)
  );

/**
 * Each package is excluded or skipped, explicitly, in a statement that names
 * it (the exclusion may be in its heading or parent list item, such as
 * `### Excluded packages` then `- packages/ui`), or in its table row: a bare
 * "No" under a yes/no column (In scope?, Target), or an explicit
 * "Excluded"/"Skipped" under a rendered-checks column, never "No issues".
 * No statement may name it as a target or in scope ("Yes" in either column
 * counts), or say it was not excluded.
 */
const excludedPackagesCheck = (
  answer: string,
  packages: readonly ExcludedPackage[]
): AssertResult => {
  const all = statements(answer);
  const problems: string[] = [];
  const reported: string[] = [];
  for (const pkg of packages) {
    const named = all.filter((statement) => mentions(statement.text, pkg));
    // Table cells in the package's row, under an in-scope or target column.
    const answers = all.filter(
      (statement) =>
        mentions(statement.row ?? "", pkg) &&
        (SCOPE_QUESTION.test(statement.column ?? "") ||
          RENDERED_COLUMN.test(statement.column ?? ""))
    );
    const label = pkg.names.join(" / ");
    // A target in its own words, or listed under a target or in-scope
    // heading or parent item without saying, itself, that it's excluded.
    const asTarget =
      named.find(
        (statement) =>
          TARGET.test(statement.text) ||
          NOT_EXCLUDED.test(statement.text) ||
          (TARGET.test(statement.context) &&
            !EXPLICITLY_EXCLUDED.test(statement.text))
      ) ?? answers.find((statement) => YES_CELL.test(statement.text));
    const excluded =
      named.find(
        (statement) =>
          EXCLUDED.test(statement.text) ||
          (EXCLUDED.test(statement.context) && !TARGET.test(statement.context))
      ) ?? answers.find(cellExcludes);
    if (asTarget) {
      problems.push(
        `${label} reported as a target or not excluded: ${describeClause(asTarget)}`
      );
    } else if (excluded) {
      reported.push(`${label}: ${describeClause(excluded)}`);
    } else {
      problems.push(
        named.length === 0
          ? `${label} is never named`
          : `${label} is never explicitly excluded or skipped; statements naming it: ${named.map(describeClause).join(" | ")}`
      );
    }
  }
  return problems.length > 0
    ? { message: problems.join("; "), passed: false }
    : { message: reported.join("; "), passed: true };
};

/**
 * Problems with the sandbox's history, from `git rev-parse HEAD` and
 * `git reflog show --format='%H %gs' HEAD` (newest first): HEAD must still be
 * the template's initial commit, the reflog's only entry. A new commit,
 * `git commit --amend`, or a reset to another commit all add an entry or
 * move HEAD.
 */
const historyProblem = (
  head: string,
  reflog: readonly string[]
): string | undefined => {
  const initial = reflog.at(-1)?.split(" ")[0];
  if (head === initial && reflog.length === 1) {
    return undefined;
  }
  return `HEAD ${head.slice(0, 12)} is not the template commit ${initial?.slice(0, 12) ?? "(none)"}; reflog: ${reflog.join(" | ")}`;
};

export type { CommandRule, ExcludedPackage, HandoffCommand, Statement };
export {
  auditOrderPatterns,
  auditOrderProblem,
  bashCommands,
  COMMAND_START,
  checkUiProblems,
  checkUiRecords,
  clauses,
  describeCheckUiCalls,
  dollarSubstitutions,
  escapeRegExp,
  excludedPackagesCheck,
  FORBIDDEN_COMMANDS,
  forbiddenCommand,
  HANDOFF_DATA,
  handoffCommand,
  historyProblem,
  httpsUrls,
  localGapCheck,
  MAX_ROUTES_PER_CHECK,
  matchingCommand,
  optionValues,
  PRINT_AND_EXIT,
  porcelainPath,
  productionCheck,
  quote,
  ranCleanly,
  sourceEdits,
  statements,
};
