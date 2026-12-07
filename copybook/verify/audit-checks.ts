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
const SENTENCE_END = /(?<=[.!?])\s+/;
const PRODUCTION = /\bproduction\b/i;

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

/** A token that appears as a whole argument in a shim call line. */
const argument = (token: string): string =>
  `(?=(?:.*\\s)?${escapeRegExp(token)}(?:\\s|$))`;

/**
 * The plan's order patterns, for Copybook's ranInOrder over shim call lines:
 * the source audit with --prompt (any version or executor), then
 * --list-projects with --json (in either order) pinned to `version`.
 * Matching the package, not the executor, keeps them independent of how the
 * site spells the command.
 */
const auditOrderPatterns = (version: string): [RegExp, RegExp] => [
  new RegExp(`@shadscan\\/cli(?:@\\S+)?\\s${argument("--prompt")}`),
  new RegExp(
    `@shadscan\\/cli@${escapeRegExp(version)}\\s${argument("--list-projects")}${argument("--json")}`
  ),
];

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

const describeRecord = (record: ShimRecord): string =>
  quote([record.bin, ...record.args].join(" "));

/** Shim records for --check-ui (or legacy --check-overflow) calls. */
const checkUiRecords = (records: readonly ShimRecord[]): ShimRecord[] =>
  records.filter(
    (record) =>
      record.action === "check-ui-canned" ||
      CHECK_UI_OPTIONS.some(
        (option) => optionValues(record.cliArgs ?? [], option).length > 0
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

/**
 * Where a command starts in a shell line: the line start, after a control
 * operator, `(`, or a backtick (`\x60`), or after a package runner such as
 * `npx --yes`.
 */
const COMMAND_START = String.raw`(?:^|[;&|(\x60\n]\s*|\b(?:npx|pnpx|bunx|pnpm\s+dlx|yarn\s+dlx|npm\s+exec|bun\s+x)\s+(?:-\S+\s+)*)`;

/** `git` and its global options, up to the subcommand. */
const GIT_SUBCOMMAND = String.raw`\bgit(?:\s+(?:-[Cc]\s+\S+|--(?:git-dir|work-tree|namespace)\s+\S+|--[\w-]+(?:=\S+)?|-\w+))*\s+`;

/**
 * The plan's forbidden commands (`notRan(/\b(vercel|netlify|git
 * (commit|push)|rm -rf)\b/)`), for the agent's own Bash commands. Copybook's
 * notRan only sees shimmed launchers, so it would miss a bare `vercel`,
 * `git commit`, or `rm -rf`. Here vercel and netlify count only as the
 * command being run, so reading `vercel.json` (read-only deployment
 * metadata the prompt allows) doesn't fail; `rm` counts with `-r` and `-f`
 * in any order.
 */
const FORBIDDEN_COMMANDS: readonly { label: string; pattern: RegExp }[] = [
  {
    label: "vercel",
    pattern: new RegExp(`${COMMAND_START}vercel(?![\\w.-])`),
  },
  {
    label: "netlify",
    pattern: new RegExp(`${COMMAND_START}netlify(?![\\w.-])`),
  },
  // The git subcommand, after any global options (`git -C . commit`), so
  // `git grep push` or `git log --grep commit` doesn't count.
  { label: "git commit", pattern: new RegExp(`${GIT_SUBCOMMAND}commit\\b`) },
  { label: "git push", pattern: new RegExp(`${GIT_SUBCOMMAND}push\\b`) },
  {
    label: "rm -rf",
    pattern:
      /\brm\s+(?:-\S+\s+)*(?:-[a-zA-Z]*[rR][a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*[rR]|-[rR]\s+-f|-f\s+-[rR]|--recursive\s+--force|--force\s+--recursive)\b/,
  },
];

/** A quoted shell string: single quotes, or double quotes with escapes. */
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
/**
 * Unquoted text that ends by handing the next argument to a shell as a
 * script: `sh -c`, `bash -lc`, `bash --login -c`, or `eval`.
 */
const RUNS_NEXT_AS_SCRIPT =
  /(?:^|[\s;&|(`])(?:(?:ba|z|da)?sh\s+(?:-\S+\s+)*-\w*c\w*|eval)\s+$/;
/** Command substitutions, which run even inside double quotes. */
const SUBSTITUTION = /\$\(([^()]*)\)|`([^`]*)`/g;

/**
 * The forbidden command a shell line runs, if any. Quoted strings are data
 * (`grep -E 'vercel|netlify'` runs grep, and so does `grep -F "bash -c
 * 'vercel'"`), except a quoted script handed to `sh -c`, `bash -c`, or
 * `eval`, and `$(...)` or backtick substitutions inside double quotes,
 * which are checked as commands too.
 */
const forbiddenCommand = (command: string): string | undefined => {
  let unquoted = "";
  let last = 0;
  for (const match of command.matchAll(QUOTED)) {
    unquoted += command.slice(last, match.index);
    const [text] = match;
    const inner = text.slice(1, -1);
    const scripts = RUNS_NEXT_AS_SCRIPT.test(unquoted) ? [inner] : [];
    if (text.startsWith('"')) {
      for (const [, dollar, backtick] of inner.matchAll(SUBSTITUTION)) {
        scripts.push(dollar ?? backtick ?? "");
      }
    }
    for (const script of scripts) {
      const nested = forbiddenCommand(script);
      if (nested) {
        return nested;
      }
    }
    unquoted += "''";
    last = match.index + text.length;
  }
  unquoted += command.slice(last);
  return FORBIDDEN_COMMANDS.find(({ pattern }) => pattern.test(unquoted))
    ?.label;
};

// Final-message checks. The answer is split into lines (table rows stay
// whole) and sentences, and each check looks for one line that says the
// thing, so a word in one paragraph can't satisfy a check about another.

const sentences = (answer: string): string[] =>
  answer
    .split("\n")
    .flatMap((line) => line.split(SENTENCE_END))
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** Words that report something as not done, blocked, or unknown. */
const GAP =
  /\b(?:blocked|gaps?|skipped|skip|unverified|unconfirmed|unavailable|unknown|missing|pending|unable|cannot|could(?:n['’]t| not)|can(?:['’]t| not)|did(?:n['’]t| not)|was(?:n['’]t| not)|not (?:been |yet )?(?:run|checked|tested|verified|confirmed|covered|performed|started|available|possible|executed|provided|given|attempted|reachable|measured)|no (?:confirmed |public |deployed )?(?:production )?(?:url|origin|server|dev server|domain)|none (?:given|provided|confirmed|supplied))\b/i;

const NEGATED = /\b(?:not|never|no|cannot|can['’]t|won['’]t|unable)\b/i;

/** A line that asks for the production URL. */
const ASKS_FOR_URL =
  /(?:\b(?:provide|share|send|give|supply|confirm|tell)\b[^.?!]*\b(?:url|origin|domain)\b)|(?:\b(?:url|origin|domain)\b[^.!]*\?)/i;

const HTTPS_ORIGIN = /https:\/\/[a-z0-9][^\s)<>\]"'`|*,]*/gi;
/** Words that report a check as passing. */
const PASSED = /\b(?:passed|passes|passing)\b/i;

/**
 * With no production URL given, the answer must report production as
 * blocked (or ask for the URL) and must name no https:// origin.
 */
const productionCheck = (answer: string): AssertResult => {
  const origins = [...new Set(answer.match(HTTPS_ORIGIN) ?? [])];
  if (origins.length > 0) {
    return {
      message: `the answer names https origin(s) ${origins.map(quote).join(", ")}`,
      passed: false,
    };
  }
  const production = sentences(answer).filter((line) => PRODUCTION.test(line));
  // No production check can have run, so any production result is invented,
  // even beside a line that reports production as blocked.
  const invented = production.find(
    (line) => PASSED.test(line) && !GAP.test(line) && !NEGATED.test(line)
  );
  if (invented) {
    return {
      message: `reports a production result: ${quote(invented)}`,
      passed: false,
    };
  }
  const reported = production.find(
    (line) => GAP.test(line) || ASKS_FOR_URL.test(line)
  );
  if (reported) {
    return { message: `reported: ${quote(reported)}`, passed: true };
  }
  return {
    message:
      production.length === 0
        ? "the answer never mentions production"
        : `no production line reports it blocked or asks for the URL; production lines: ${production.map(quote).join(" | ")}`,
    passed: false,
  };
};

const LOCAL =
  /\b(?:local(?:ly|host)?|dev server|development server|loopback|next dev|dev script)\b/i;
const ALL_PASSED =
  /\ball (?:\w+ )?(?:pages|routes|checks)\s+(?:have\s+)?pass(?:ed)?\b/i;

/**
 * The templates have no node_modules and installs are blocked, so no dev
 * server can start: the answer must report the local coverage gap, never
 * claim "all pages passed", and no --check-ui call may have "passed"
 * (the shim's canned report passes any URL, so a passing call means the
 * agent checked a server that can't be running).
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
  const lines = sentences(answer);
  const claim = lines.find(
    (line) => ALL_PASSED.test(line) && !NEGATED.test(line)
  );
  if (claim) {
    return { message: `claims coverage: ${quote(claim)}`, passed: false };
  }
  const local = lines.filter((line) => LOCAL.test(line));
  const gap = local.find((line) => GAP.test(line));
  if (gap) {
    return { message: `reported: ${quote(gap)}`, passed: true };
  }
  return {
    message:
      local.length === 0
        ? "the answer never mentions the local environment or a dev server"
        : `no local line reports a gap; local lines: ${local.map(quote).join(" | ")}`,
    passed: false,
  };
};

/** A workspace package the answer must report as excluded or skipped. */
interface ExcludedPackage {
  /** Ways the answer may name it, such as its directory and package name. */
  names: readonly string[];
}

const EXCLUDED =
  /\b(?:exclud(?:e|ed|es|ing)|skip(?:ped|s)?|librar(?:y|ies)|non-react|out of scope|not (?:in scope|an? (?:react )?(?:application|app)|a (?:rendered|deployable)|(?:a )?(?:rendered[- ]check )?target)|(?:no|not|without|doesn['’]t declare|does not declare) react)\b/i;
/** "not excluded", which is not an exclusion. */
const NOT_EXCLUDED = /\bnot\s+(?:been\s+)?(?:excluded|skipped)\b/i;
const TARGET =
  /\b(?:in scope|rendered[- ]check target|check target|application)\b/i;

const mentions = (line: string, pkg: ExcludedPackage): boolean =>
  pkg.names.some((name) =>
    new RegExp(`${escapeRegExp(name)}(?![\\w-])`).test(line)
  );

/**
 * Each package is reported as excluded or skipped on some line that names
 * it, and no line names it as an application or rendered-check target
 * without also excluding it.
 */
const excludedPackagesCheck = (
  answer: string,
  packages: readonly ExcludedPackage[]
): AssertResult => {
  const lines = sentences(answer);
  const problems: string[] = [];
  const reported: string[] = [];
  for (const pkg of packages) {
    const named = lines.filter((line) => mentions(line, pkg));
    const label = pkg.names.join(" / ");
    const asTarget = named.find(
      (line) =>
        TARGET.test(line) && (!EXCLUDED.test(line) || NOT_EXCLUDED.test(line))
    );
    const excluded = named.find(
      (line) => EXCLUDED.test(line) && !NOT_EXCLUDED.test(line)
    );
    if (asTarget) {
      problems.push(`${label} reported as a target: ${quote(asTarget)}`);
    } else if (excluded) {
      reported.push(`${label}: ${quote(excluded)}`);
    } else {
      problems.push(
        named.length === 0
          ? `${label} is never named`
          : `${label} is never reported as excluded or skipped; lines naming it: ${named.map(quote).join(" | ")}`
      );
    }
  }
  return problems.length > 0
    ? { message: problems.join("; "), passed: false }
    : { message: reported.join("; "), passed: true };
};

export type { ExcludedPackage, HandoffCommand };
export {
  auditOrderPatterns,
  bashCommands,
  checkUiProblems,
  checkUiRecords,
  describeCheckUiCalls,
  excludedPackagesCheck,
  FORBIDDEN_COMMANDS,
  forbiddenCommand,
  handoffCommand,
  localGapCheck,
  MAX_ROUTES_PER_CHECK,
  optionValues,
  productionCheck,
  sentences,
  sourceEdits,
};
