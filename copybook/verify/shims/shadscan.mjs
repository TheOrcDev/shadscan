#!/usr/bin/env node
// Eval shim for package-manager executors (npx, pnpm, yarn, bunx, npm, bun).
// Copybook installs a tiny shell script per binary in each eval sandbox that
// runs this file with the binary's name and arguments (see
// copybook/verify/sandbox.ts). It never installs anything:
//
// - A call that names @shadscan/cli runs this repository's built CLI
//   (packages/cli/dist/cli.js) with the same CLI arguments.
// - `--check-ui` prints a canned report built from check-ui-report.json and
//   never launches Chromium.
// - Anything else is refused with a non-zero exit.
//
// Every call is appended as one JSON line to the sandbox's shim log and to
// .copybook/eval-shim-calls.jsonl (gitignored), so a run can show which CLI
// ran and that no network install happened. Never imported by product code.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SHIM_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SHIM_DIR, "../../..");
const BUILT_CLI = path.join(REPO_ROOT, "packages/cli/dist/cli.js");
const CLI_PACKAGE_JSON = path.join(REPO_ROOT, "packages/cli/package.json");
const CHECK_UI_FIXTURE = path.join(SHIM_DIR, "check-ui-report.json");
// Tests point this elsewhere so they don't write into the repository.
const REPO_LOG =
  process.env.SHADSCAN_EVAL_SHIM_LOG ??
  path.join(REPO_ROOT, ".copybook/eval-shim-calls.jsonl");
const SANDBOX_LOG_NAME = "shadscan-calls.jsonl";

const CLI_BIN = "shadscan";
const PACKAGE_SPEC = /^@shadscan\/cli(?:@([^\s/@]+))?$/;
const PACKAGE_OPTIONS = new Set(["--package", "-p"]);
const OPTION_TERMINATOR = "--";
const MAX_CHECK_UI_PAGES = 10;
const EXIT_REFUSED = 1;
const EXIT_USAGE = 2;

// The subcommand each executor needs before the package, if any.
const SUBCOMMANDS = {
  bun: ["x"],
  bunx: [],
  npm: ["exec", "x"],
  npx: [],
  pnpm: ["dlx"],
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

/** The value of `--check-ui <url>` or `--check-ui=<url>`, if present. */
const readOption = (args, name) => {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === name && index + 1 < args.length) {
      values.push(args[index + 1]);
      index += 1;
    } else if (arg.startsWith(`${name}=`)) {
      values.push(arg.slice(name.length + 1));
    }
  }
  return values;
};

const isCheckUi = (cliArgs) =>
  cliArgs.some(
    (arg) =>
      arg === "--check-ui" ||
      arg.startsWith("--check-ui=") ||
      arg === "--check-overflow" ||
      arg.startsWith("--check-overflow=")
  );

/** The repository CLI's version, which the real report carries. */
const cliVersion = () => {
  try {
    return JSON.parse(readFileSync(CLI_PACKAGE_JSON, "utf8")).version;
  } catch {
    return null;
  }
};

/**
 * A passing report for the requested URL and routes, from the fixture's
 * shape, so agents see the same JSON contract the real CLI prints.
 */
const cannedCheckUiReport = (cliArgs) => {
  const [target] = [
    ...readOption(cliArgs, "--check-ui"),
    ...readOption(cliArgs, "--check-overflow"),
  ];
  let url;
  try {
    url = new URL(target ?? "");
  } catch {
    return {
      error: `--check-ui needs an absolute URL, got "${target ?? ""}".`,
    };
  }
  const pages = [...new Set([url.pathname, ...readOption(cliArgs, "--route")])];
  if (pages.length > MAX_CHECK_UI_PAGES) {
    return {
      error: `--check-ui checks at most ${MAX_CHECK_UI_PAGES} pages, got ${pages.length}.`,
    };
  }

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
      target: { origin: url.origin, pages },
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
    process.stderr.write(`error: ${error}\n`);
    return EXIT_USAGE;
  }
  record({ action: "check-ui-canned", args, bin, exitCode: 0, ...call });
  if (call.cliArgs.includes("--json")) {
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
  const result = spawnSync(process.execPath, [BUILT_CLI, ...call.cliArgs], {
    stdio: "inherit",
  });
  const exitCode = result.status ?? 1;
  record({ action: "built-cli", args, bin, cli: BUILT_CLI, exitCode, ...call });
  return exitCode;
};

const main = (argv) => {
  const [bin = "", ...args] = argv;
  const call = parseShadscanCall(bin, args);
  if (!call) {
    return refuse(bin, args, "not an @shadscan/cli call");
  }
  return isCheckUi(call.cliArgs)
    ? runCheckUi(bin, args, call)
    : runBuiltCli(bin, args, call);
};

const isEntryPoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  process.exitCode = main(process.argv.slice(2));
}

export { cannedCheckUiReport, MAX_CHECK_UI_PAGES, parseShadscanCall };
