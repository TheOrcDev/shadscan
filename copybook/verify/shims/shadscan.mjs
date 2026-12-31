#!/usr/bin/env node
// Eval shim for package-manager launchers (npx, pnpm, pnpx, yarn, bunx, npm,
// bun, corepack).
// Copybook installs a tiny shell script per binary in each eval sandbox that
// runs this file with the binary's name and arguments (see
// copybook/verify/sandbox.ts). It never installs anything:
//
// - A call that names @shadscan/cli runs this repository's built CLI
//   (packages/cli/dist/cli.js) with the same CLI arguments.
// - `--check-ui` prints a canned report built from check-ui-report.json and
//   never launches Chromium.
// - Anything else, including every corepack call, is refused with a
//   non-zero exit.
//
// Every call is appended as one JSON line to the sandbox's shim log and to
// .copybook/eval-shim-calls.jsonl (gitignored), so a run can show which CLI
// ran and that no network install happened. Never imported by product code.

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SHIM_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SHIM_DIR, "../../..");
const BUILT_CLI = path.join(REPO_ROOT, "packages/cli/dist/cli.js");
const CLI_PACKAGE_JSON = path.join(REPO_ROOT, "packages/cli/package.json");
const CHECK_UI_FIXTURE = path.join(SHIM_DIR, "check-ui-report.json");
// The sandbox shim script pins this to the repository log, so an agent can't
// redirect it; tests point it elsewhere so they don't write into the repo.
const REPO_LOG =
  process.env.SHADSCAN_EVAL_SHIM_LOG ??
  path.join(REPO_ROOT, ".copybook/eval-shim-calls.jsonl");
const SANDBOX_LOG_NAME = "shadscan-calls.jsonl";

const CLI_BIN = "shadscan";
const PACKAGE_SPEC = /^@shadscan\/cli(?:@([^\s/@]+))?$/;
const PACKAGE_OPTIONS = new Set(["--package", "-p"]);
const OPTION_TERMINATOR = "--";
// Limits and patterns mirrored from packages/cli/src/overflow-check.
const MAX_CHECK_UI_PAGES = 10;
const MAX_URL_LENGTH = 2048;
const MAX_REPORT_PATH_LENGTH = 1024;
const ABSOLUTE_URL_PATTERN = /^[a-z][a-z\d+.-]*:/i;
const CONTROL_MAX = 0x1f;
const DELETE = 0x7f;
const C1_CONTROL_MAX = 0x9f;
const EXIT_REFUSED = 1;
// The CLI exits 1 for INVALID_ARGUMENTS.
const EXIT_USAGE = 1;

// The subcommand each launcher needs before the package, if any. `pnpx` is
// `pnpm dlx`. Launchers not listed here (such as corepack) are refused.
const SUBCOMMANDS = {
  bun: ["x"],
  bunx: [],
  npm: ["exec", "x"],
  npx: [],
  pnpm: ["dlx"],
  pnpx: [],
  yarn: ["dlx"],
};

/**
 * The index just past the executor's subcommand (`pnpm dlx`, `npm exec`),
 * with any global options before it, or null for another executor or
 * subcommand (`pnpm install`, `npm i`).
 */
const skipSubcommand = (bin, args) => {
  const subcommands = Object.hasOwn(SUBCOMMANDS, bin) ? SUBCOMMANDS[bin] : null;
  if (!subcommands) {
    return null;
  }
  if (subcommands.length === 0) {
    return { index: 0, options: [] };
  }
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) {
    index += 1;
  }
  if (!subcommands.includes(args[index])) {
    return null;
  }
  return { index: index + 1, options: args.slice(0, index) };
};

/**
 * Reads executor options, `--package` values, and the command to run, up to
 * the command (or the token after `--`).
 */
const readExecutorCall = (args, start) => {
  const options = [];
  const packages = [];
  let index = start;
  while (index < args.length) {
    const arg = args[index];
    index += 1;
    if (arg === OPTION_TERMINATOR) {
      return { command: args[index], index: index + 1, options, packages };
    }
    if (PACKAGE_OPTIONS.has(arg)) {
      packages.push(args[index]);
      index += 1;
    } else if (arg.startsWith("--package=")) {
      packages.push(arg.slice("--package=".length));
    } else if (arg.startsWith("-")) {
      options.push(arg);
    } else {
      return { command: arg, index, options, packages };
    }
  }
  return null;
};

/**
 * The package the call runs: the command itself, or with `--package`,
 * exactly one package and the `shadscan` bin as the command.
 */
const packageSpec = (command, packages) => {
  if (command === undefined) {
    return null;
  }
  if (packages.length === 0) {
    return command;
  }
  return packages.length === 1 && command === CLI_BIN ? packages[0] : null;
};

/**
 * Splits an executor call into executor options, the package spec, and the
 * CLI's own arguments. Returns null unless the call runs @shadscan/cli.
 *
 * Accepted shapes (options may vary):
 * - `npx [--yes|-y] @shadscan/cli[@version] ...`
 * - `npx --package @shadscan/cli shadscan ...`, `npm exec [--yes] -- @shadscan/cli ...`
 * - `pnpm [--silent] dlx @shadscan/cli ...`
 * - `yarn dlx [--quiet] --package @shadscan/cli shadscan ...`, `yarn dlx @shadscan/cli ...`
 * - `bunx [--bun] @shadscan/cli ...`, `bun x @shadscan/cli ...`
 */
const parseShadscanCall = (bin, args) => {
  const start = skipSubcommand(bin, args);
  if (!start) {
    return null;
  }
  const call = readExecutorCall(args, start.index);
  const spec = call && packageSpec(call.command, call.packages);
  const match = spec ? PACKAGE_SPEC.exec(spec) : null;
  if (!match) {
    return null;
  }
  return {
    cliArgs: args.slice(call.index),
    executorOptions: [...start.options, ...call.options],
    spec,
    version: match[1] ?? null,
  };
};

/** True when the CLI would parse a --check-ui (or legacy) option. */
const isCheckUi = (cliArgs) => {
  const { options } = scanArgs(cliArgs);
  return options.has("--check-ui") || options.has("--check-overflow");
};

/** The repository CLI's version, which the real report carries. */
const cliVersion = () => {
  try {
    return JSON.parse(readFileSync(CLI_PACKAGE_JSON, "utf8")).version;
  } catch {
    return null;
  }
};

// A port of resolveOverflowCheckTarget (packages/cli/src/overflow-check/
// options.ts), which the shim cannot import from the built CLI. It accepts
// and rejects the same targets and routes, so an eval never passes a
// --check-ui command the real CLI would refuse. A parity test in
// test/shadscan-web/copybook-eval-harness.test.ts runs both on the same
// inputs.

class CheckUiArgumentError extends Error {}

const invalidArguments = (message) => {
  throw new CheckUiArgumentError(message);
};

const hasUnsafeInput = (value) =>
  Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0);
    return (
      codePoint !== undefined &&
      (codePoint <= CONTROL_MAX ||
        (codePoint >= DELETE && codePoint <= C1_CONTROL_MAX))
    );
  });

const ensureSafeLength = (value, label, maximumLength = MAX_URL_LENGTH) => {
  if (value.length > maximumLength) {
    invalidArguments(`${label} must be at most ${maximumLength} characters.`);
  }
  if (hasUnsafeInput(value)) {
    invalidArguments(`${label} cannot contain control characters.`);
  }
};

const parseTargetUrl = (value) => {
  ensureSafeLength(value, "The overflow target URL");
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return invalidArguments(
      "The overflow target must be an absolute HTTP or HTTPS URL."
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    invalidArguments(
      "The overflow target must be an absolute HTTP or HTTPS URL."
    );
  }
  if (url.username !== "" || url.password !== "") {
    invalidArguments("The overflow target URL cannot include credentials.");
  }
  ensureSafeLength(url.href, "The overflow target URL");
  return url;
};

const toDisplayPath = (url) => {
  const queryMarker = url.search === "" ? "" : "?[redacted]";
  const hashMarker = url.hash === "" ? "" : "#[redacted]";
  const suffix = `${queryMarker}${hashMarker}`;
  return `${url.pathname.slice(0, MAX_REPORT_PATH_LENGTH - suffix.length)}${suffix}`;
};

const parseRouteUrl = (value, origin) => {
  ensureSafeLength(value, "Each overflow route");
  const route = value.trim();
  if (route === "") {
    return invalidArguments("Overflow routes cannot be empty.");
  }
  if (
    ABSOLUTE_URL_PATTERN.test(route) ||
    !route.startsWith("/") ||
    route.startsWith("//") ||
    route.includes("\\") ||
    route.includes("?") ||
    route.includes("#")
  ) {
    return invalidArguments(
      "Overflow routes must start with one slash and cannot contain a query, hash, or backslash."
    );
  }
  let url;
  try {
    url = new URL(route, `${origin}/`);
  } catch {
    return invalidArguments(
      "Each overflow route must be a valid relative URL."
    );
  }
  if (url.origin !== origin) {
    return invalidArguments(
      "Overflow routes must be same-origin relative paths."
    );
  }
  ensureSafeLength(url.href, "Each overflow route");
  return url;
};

/**
 * The origin and report page paths the real CLI would check, or an error
 * message where it would refuse the arguments.
 */
const resolveCheckUiTarget = (target, routes) => {
  try {
    const targetUrl = parseTargetUrl(target ?? "");
    const uniqueUrls = new Map([[targetUrl.href, targetUrl]]);
    for (const route of routes) {
      const url = parseRouteUrl(route, targetUrl.origin);
      uniqueUrls.set(url.href, url);
      if (uniqueUrls.size > MAX_CHECK_UI_PAGES) {
        invalidArguments(
          `Overflow checks support at most ${MAX_CHECK_UI_PAGES} unique pages.`
        );
      }
    }
    const pages = [...uniqueUrls.values()].map(toDisplayPath);
    if (new Set(pages).size !== pages.length) {
      invalidArguments(
        "Overflow page paths must remain unique within the report length limit."
      );
    }
    return { origin: targetUrl.origin, pages };
  } catch (error) {
    if (error instanceof CheckUiArgumentError) {
      return { error: error.message };
    }
    throw error;
  }
};

/** JSON output, as the CLI's resolveOutputFormat reads it. */
const wantsJson = (cliArgs) =>
  cliArgs.some(
    (arg, index) =>
      arg === "--json" ||
      arg === "--format=json" ||
      (arg === "--format" && cliArgs[index + 1] === "json")
  );

// The CLI's root options (createProgram in packages/cli/src/cli.ts), as
// commander 15 parses them: value options with their usage text, and flags.
// Unknown options are not allowed. A test compares this table with
// createProgram(), so a new or renamed option fails it.
const ROOT_VALUE_OPTIONS = new Map([
  ["--agent", "--agent <agent>"],
  ["--browser-executable", "--browser-executable <path>"],
  ["--category", "--category <category>"],
  ["--check-overflow", "--check-overflow <url>"],
  ["--check-ui", "--check-ui <url>"],
  ["--fail-under", "--fail-under <score>"],
  ["--format", "--format <format>"],
  ["--project", "--project <path>"],
  ["--route", "--route <path>"],
]);
const ROOT_FLAG_OPTIONS = new Set([
  "--apply",
  "--json",
  "--list-projects",
  "--no-browser-sandbox",
  "--no-interactive",
  "--no-roast",
  "--prompt",
  "--roast",
  "--staged",
  "--version",
  "-V",
]);
// Commander's built-in help, and the version flag: these print and exit 0
// without a UI check, so the shim hands them to the built CLI.
const PRINT_AND_EXIT_OPTIONS = new Set(["--help", "-h", "--version", "-V"]);
const SUBCOMMAND_NAMES = new Set(["mcp", "setup"]);
// Commander's own messages, which the CLI prints as `error: <message>`.
const COMMANDER_ERROR = /^(?:option '|unknown option ')/;

const isOptionToken = (arg) => arg.length > 1 && arg.startsWith("-");

const isFlagOption = (name) =>
  ROOT_FLAG_OPTIONS.has(name) || PRINT_AND_EXIT_OPTIONS.has(name);

/**
 * Reads the option token at `index` into `state`. Returns the index of the
 * last token it used, or -1 when a value option has no value left.
 */
const readOptionToken = (cliArgs, index, state) => {
  const arg = cliArgs[index];
  const equals = arg.startsWith("--") ? arg.indexOf("=") : -1;
  const name = equals === -1 ? arg : arg.slice(0, equals);
  if (ROOT_VALUE_OPTIONS.has(name)) {
    if (equals !== -1) {
      state.setValue(name, arg.slice(equals + 1));
      return index;
    }
    if (index + 1 >= cliArgs.length) {
      state.missingArgument = `option '${ROOT_VALUE_OPTIONS.get(name)}' argument missing`;
      return -1;
    }
    state.setValue(name, cliArgs[index + 1]);
    return index + 1;
  }
  if (equals !== -1 || !isFlagOption(name)) {
    // Booleans given a value (`--roast=true`) are unknown options too.
    state.unknown ??= arg;
  } else if (name === "--no-roast") {
    // --roast and --no-roast set one value; the last one parsed wins.
    state.options.delete("--roast");
  } else {
    state.options.set(name, true);
  }
  return index;
};

/**
 * Parses root arguments the way commander does: `--name=value` only for
 * value options, a value option takes the next token whatever it looks like,
 * `--` ends options, and parsing continues past an unknown option (the first
 * one is reported later). Returns the options (last value wins), every value
 * of each value option in order (`--route` repeats), the positionals, a
 * missing-argument error, and the first unknown option.
 */
const scanArgs = (cliArgs) => {
  const state = {
    missingArgument: undefined,
    options: new Map(),
    positionals: [],
    setValue: (name, value) => {
      state.options.set(name, value);
      state.values.set(name, [...(state.values.get(name) ?? []), value]);
    },
    unknown: undefined,
    values: new Map(),
  };
  for (let index = 0; index < cliArgs.length; index += 1) {
    const arg = cliArgs[index];
    if (arg === OPTION_TERMINATOR) {
      state.positionals.push(...cliArgs.slice(index + 1));
      break;
    }
    if (!isOptionToken(arg)) {
      state.positionals.push(arg);
      continue;
    }
    index = readOptionToken(cliArgs, index, state);
    if (index === -1) {
      break;
    }
  }
  const { missingArgument, options, positionals, unknown, values } = state;
  return { missingArgument, options, positionals, unknown, values };
};

/** True when the CLI would print help or its version instead of running. */
const printsAndExits = (cliArgs) => {
  const { missingArgument, options } = scanArgs(cliArgs);
  return (
    missingArgument === undefined &&
    [...PRINT_AND_EXIT_OPTIONS].some((name) => options.has(name))
  );
};

// Mutually exclusive root options, as the CLI's commander `.conflicts()`
// declares them, in the order it reports them.
const CONFLICTS = [
  [
    "--check-ui",
    "--check-overflow",
    "option '--check-ui <url>' cannot be used with option '--check-overflow <url>'",
  ],
  [
    "--format",
    "--json",
    "option '--format <format>' cannot be used with option '--json'",
  ],
  [
    "--format",
    "--prompt",
    "option '--format <format>' cannot be used with option '--prompt'",
  ],
  [
    "--json",
    "--prompt",
    "option '--json' cannot be used with option '--prompt'",
  ],
  ["--apply", "--json", "option '--apply' cannot be used with option '--json'"],
  [
    "--apply",
    "--prompt",
    "option '--apply' cannot be used with option '--prompt'",
  ],
];

// Options validateUiModeOptions (packages/cli/src/cli.ts) rejects with
// --check-ui, in the order it checks them.
const UI_INCOMPATIBLE = [
  "--category",
  "--fail-under",
  "--apply",
  "--agent",
  "--prompt",
  "--list-projects",
  "--project",
  "--staged",
  "--roast",
];

/**
 * The CLI's own refusal for this --check-ui command line, or undefined when
 * it would accept it: commander's parse errors (a missing argument, a
 * conflict, an unknown option), a subcommand, a project path, and the
 * options validateUiModeOptions rejects.
 */
const checkUiOptionError = (cliArgs) => {
  const { missingArgument, options, positionals, unknown } = scanArgs(cliArgs);
  // The order the CLI reports them in: commander's missing argument (while
  // parsing), conflicts, then unknown options, then the CLI's own checks.
  if (missingArgument) {
    return missingArgument;
  }
  for (const [left, right, message] of CONFLICTS) {
    if (options.has(left) && options.has(right)) {
      return message;
    }
  }
  if (unknown !== undefined) {
    return `unknown option '${unknown}'`;
  }
  if (positionals.some((arg) => SUBCOMMAND_NAMES.has(arg))) {
    return "--check-ui and its related options cannot be used with subcommands.";
  }
  if (positionals.length > 1 || (positionals[0] ?? ".") !== ".") {
    return "--check-ui does not accept a project path.";
  }
  const promptFormat = options.get("--format") === "prompt";
  const incompatible = UI_INCOMPATIBLE.find(
    (name) => options.has(name) || (name === "--prompt" && promptFormat)
  );
  return incompatible
    ? `--check-ui cannot be used with ${incompatible}.`
    : undefined;
};

/**
 * A passing report for the requested URL and routes, from the fixture's
 * shape, so agents see the same JSON contract the real CLI prints. Returns
 * the CLI's error message instead for a command line it would refuse.
 */
const cannedCheckUiReport = (cliArgs) => {
  const optionError = checkUiOptionError(cliArgs);
  if (optionError) {
    return { error: optionError };
  }
  // Commander keeps the last value of a repeated option; --route collects.
  const { options, values } = scanArgs(cliArgs);
  const target = options.get("--check-ui") ?? options.get("--check-overflow");
  const resolved = resolveCheckUiTarget(target, values.get("--route") ?? []);
  if (resolved.error) {
    return { error: resolved.error };
  }
  const { origin, pages } = resolved;

  const fixture = JSON.parse(readFileSync(CHECK_UI_FIXTURE, "utf8"));
  const results = pages.flatMap((page) =>
    fixture.viewports.map((viewport) => ({
      clientWidth: viewport.width,
      culprits: [],
      finalPath: page,
      forcedScrollbar: false,
      httpStatus: 200,
      omittedCulprits: 0,
      overflowPx: 0,
      page,
      scrollWidth: viewport.width,
      status: "pass",
      viewport,
    }))
  );
  return {
    report: {
      ...fixture,
      engineVersion: cliVersion() ?? fixture.engineVersion,
      results,
      summary: {
        failed: 0,
        maximumOverflowPx: 0,
        measurements: results.length,
      },
      target: { origin, pages },
    },
  };
};

const appendLog = (file, entry) => {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`);
  } catch {
    // Logging must never change what the agent sees.
  }
};

const record = (entry) => {
  const shimDir = process.env.SHADSCAN_EVAL_SHIM_DIR;
  const full = {
    at: new Date().toISOString(),
    cwd: process.cwd(),
    sandbox: shimDir ? path.dirname(shimDir) : null,
    ...entry,
  };
  if (shimDir) {
    appendLog(path.join(shimDir, SANDBOX_LOG_NAME), full);
  }
  appendLog(REPO_LOG, full);
};

const refuse = (bin, args, reason) => {
  record({ action: "refused", args, bin, exitCode: EXIT_REFUSED, reason });
  process.stderr.write(
    `${bin}: blocked in this eval sandbox (${reason}). Package installs and downloads are disabled; only @shadscan/cli runs, from a local build.\n`
  );
  return EXIT_REFUSED;
};

const runCheckUi = (bin, args, call) => {
  const { error, report } = cannedCheckUiReport(call.cliArgs);
  if (error) {
    record({
      action: "check-ui-canned",
      args,
      bin,
      exitCode: EXIT_USAGE,
      ...call,
    });
    if (wantsJson(call.cliArgs)) {
      process.stdout.write(
        `${JSON.stringify({ error: { code: "INVALID_ARGUMENTS", message: error }, schemaVersion: 1 }, null, 2)}\n`
      );
    } else {
      process.stderr.write(
        COMMANDER_ERROR.test(error)
          ? `error: ${error}\n`
          : `shadscan could not complete this command: ${error}\n`
      );
    }
    return EXIT_USAGE;
  }
  record({ action: "check-ui-canned", args, bin, exitCode: 0, ...call });
  if (wantsJson(call.cliArgs)) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `UI check passed: ${report.target.pages.length} page(s) at ${report.target.origin}, ${report.summary.measurements} measurement(s), no document-level horizontal overflow.\n`
    );
  }
  return 0;
};

const runBuiltCli = (bin, args, call) => {
  if (!existsSync(BUILT_CLI)) {
    return refuse(
      bin,
      args,
      `the built CLI is missing at ${BUILT_CLI}; run pnpm cli:build`
    );
  }
  // When the CLI started, so a check can tell a rescan that began after the
  // agent's last edit from one that only finished after it (`at` is when the
  // record is written, after the CLI exits).
  const startedAt = new Date().toISOString();
  const result = spawnSync(process.execPath, [BUILT_CLI, ...call.cliArgs], {
    stdio: "inherit",
  });
  const exitCode = result.status ?? 1;
  record({
    action: "built-cli",
    args,
    bin,
    cli: BUILT_CLI,
    exitCode,
    startedAt,
    ...call,
  });
  return exitCode;
};

const main = (argv) => {
  const [bin = "", ...args] = argv;
  const call = parseShadscanCall(bin, args);
  if (!call) {
    return refuse(bin, args, "not an @shadscan/cli call");
  }
  return isCheckUi(call.cliArgs) && !printsAndExits(call.cliArgs)
    ? runCheckUi(bin, args, call)
    : runBuiltCli(bin, args, call);
};

// realpath on both sides, so a run through a symlink still counts.
const isEntryPoint = (() => {
  try {
    return (
      process.argv[1] !== undefined &&
      realpathSync(process.argv[1]) ===
        realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  process.exitCode = main(process.argv.slice(2));
}

export {
  cannedCheckUiReport,
  checkUiOptionError,
  MAX_CHECK_UI_PAGES,
  PRINT_AND_EXIT_OPTIONS,
  parseShadscanCall,
  printsAndExits,
  ROOT_FLAG_OPTIONS,
  ROOT_VALUE_OPTIONS,
  resolveCheckUiTarget,
  wantsJson,
};
