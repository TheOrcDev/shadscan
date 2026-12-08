import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { AgentAdapter, AgentInput, AgentRun } from "@copybook/cli";
import { collectCommands } from "@copybook/core";
import { containmentProblem } from "./containment.mjs";
import { prepareTemplate, processEnv, REPO_ROOT, strictEnv } from "./sandbox";

// Coding agents for Copybook-engine evals on Warchief. The agent under test
// is Claude Code on Opus 5.5 (decision D3), reached through the Claude Hub:
// the inherited CLAUDE_CONFIG_DIR profile's settings.json sets the hub's
// ANTHROPIC_BASE_URL and an apiKeyHelper. Each trial runs `claude --bare
// --settings <copy of that settings.json>` with CLAUDE_CONFIG_DIR pointed at a
// throwaway dir holding only that copy. Every process gets only the strict
// allowlist in sandbox.ts (strictEnv); no API key is ever read, passed, or
// stored here. Never imported by product code. See docs/copybook-evals.md.

/** The model the agent under test always runs on (decision D3). */
const HUB_CLAUDE_MODEL = "claude-opus-5-5";
const HUB_CLAUDE_NAME = "hub-claude-code";

/**
 * The only variables the hub adapter adds to the base allowlist (HOME, LANG,
 * PATH, TERM, TMPDIR, USER). Copybook reads `env` to pass them through.
 */
const HUB_ENV = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL"] as const;

/** Defaults for real evals (slices 8 and 9); the smoke eval overrides trials. */
const EVAL_DEFAULTS = {
  maxCostUsd: 2,
  // Two of three trials. Copybook passes an eval when passRate >= this, and
  // 2 / 3 is 0.666…, so 0.67 would have required all three.
  passRate: 2 / 3,
  timeoutMs: 15 * 60_000,
  trials: 3,
} as const;

const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const KILL_GRACE_MS = 5000;
const SETTINGS_FILE = "settings.json";
const PRIVATE_FILE_MODE = 0o600;

type HostEnv = Readonly<Record<string, string | undefined>>;

const onPath = (bin: string, env: HostEnv): boolean =>
  (env.PATH ?? "")
    .split(path.delimiter)
    .some((dir) => dir !== "" && existsSync(path.join(dir, bin)));

interface HostFacts {
  env?: HostEnv;
  hasClaude?: boolean;
  linkedWorktree?: boolean;
  platform?: NodeJS.Platform;
}

/**
 * Why the hub agent can't run here, or undefined when it can: the
 * containment rules (containment.mjs), then the hub profile and `claude`.
 * Facts default to this process and repository.
 */
const hubUnavailableReason = (facts: HostFacts = {}): string | undefined => {
  const env = facts.env ?? process.env;
  const containment = containmentProblem({
    cwd: REPO_ROOT,
    env,
    ...(facts.linkedWorktree === undefined
      ? {}
      : { linkedWorktree: facts.linkedWorktree }),
    ...(facts.platform === undefined ? {} : { platform: facts.platform }),
  });
  if (containment) {
    return containment;
  }
  const configDir = env.CLAUDE_CONFIG_DIR;
  if (!configDir) {
    return "CLAUDE_CONFIG_DIR is not set; run from a Claude Hub thread (--account hub) on Warchief";
  }
  if (!existsSync(path.join(configDir, SETTINGS_FILE))) {
    return "CLAUDE_CONFIG_DIR has no settings.json with the hub's base URL and key helper";
  }
  if (!(facts.hasClaude ?? onPath("claude", env))) {
    return "claude is not on PATH";
  }
  return undefined;
};

/**
 * A per-trial Claude config dir holding only a copy (mode 0600) of the hub
 * profile's settings.json (the hub's base URL and key helper), next to the
 * sandbox's project so Copybook removes it with the sandbox. Claude Code
 * writes session state into its config dir (.claude.json, sessions, backups,
 * spilled tool results), which must not land in the real hub profile, and the
 * agent under test sees this path instead of the profile's.
 */
const throwawayConfigDir = async (
  cwd: string,
  profileDir: string
): Promise<string> => {
  const dir = await mkdtemp(path.join(path.dirname(cwd), "claude-config-"));
  const settings = path.join(dir, SETTINGS_FILE);
  await copyFile(path.join(profileDir, SETTINGS_FILE), settings);
  await chmod(settings, PRIVATE_FILE_MODE);
  return dir;
};

/** The per-trial spend cap: the spec's, or EVAL_DEFAULTS.maxCostUsd. */
const trialCap = (input: Pick<AgentInput, "maxCostUsd">): number =>
  input.maxCostUsd ?? EVAL_DEFAULTS.maxCostUsd;

const hubClaudeArgs = (input: AgentInput, configDir: string): string[] => [
  "-p",
  input.prompt,
  "--output-format",
  "stream-json",
  "--verbose",
  "--permission-mode",
  "bypassPermissions",
  "--no-session-persistence",
  // --bare keeps the profile's CLAUDE.md, hooks, plugins, and MCP servers out
  // of the agent under test; --settings gives back only the hub settings.
  "--bare",
  "--settings",
  path.join(configDir, SETTINGS_FILE),
  "--model",
  HUB_CLAUDE_MODEL,
  "--max-budget-usd",
  String(trialCap(input)),
];

const RESULT_EVENT_MARKER = '"type":"result"';

interface ResultEvent {
  cost?: number;
  result?: string;
}

/**
 * A stream-json line parsed as a `result` event, or undefined for any other
 * line. The cost is kept only when it is a finite number >= 0, so a NaN can
 * never reach Copybook's budget total.
 */
const parseResultEvent = (line: string): ResultEvent | undefined => {
  if (!line.includes(RESULT_EVENT_MARKER)) {
    return undefined;
  }
  let event: { result?: unknown; total_cost_usd?: unknown; type?: unknown };
  try {
    event = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (event?.type !== "result") {
    return undefined;
  }
  const cost = event.total_cost_usd;
  return {
    ...(typeof cost === "number" && Number.isFinite(cost) && cost >= 0
      ? { cost }
      : {}),
    ...(typeof event.result === "string" ? { result: event.result } : {}),
  };
};

/**
 * Follows the full stream as it arrives, independent of the capped
 * transcript: the reported cost and the last `result` line.
 */
const createResultTracker = () => {
  let pending = "";
  let cost: number | undefined;
  let resultLine: string | undefined;
  const take = (line: string) => {
    const event = parseResultEvent(line);
    if (event) {
      resultLine = line;
      cost = event.cost ?? cost;
    }
  };
  const flush = () => {
    take(pending);
    pending = "";
  };
  return {
    cost: (): number | undefined => {
      flush();
      return cost;
    },
    push: (chunk: string): void => {
      const lines = `${pending}${chunk}`.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        take(line);
      }
    },
    resultLine: (): string | undefined => {
      flush();
      return resultLine;
    },
  };
};

interface ProcessResult {
  durationMs: number;
  exitCode: number | null;
  stderr: string;
  stdout: string;
  /** stdout reached MAX_TRANSCRIPT_BYTES and the rest was dropped. */
  stdoutTruncated: boolean;
  timedOut: boolean;
}

const appendCapped = (current: string, chunk: string): string =>
  current.length >= MAX_TRANSCRIPT_BYTES
    ? current
    : current + chunk.slice(0, MAX_TRANSCRIPT_BYTES - current.length);

const INTERRUPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Kills a detached process group, and runs a synchronous cleanup, if this
 * process exits or is interrupted before the group finishes. Copybook's own
 * cleanup only covers children it spawned, and the signal is re-raised
 * synchronously, so async `finally` blocks never run on that path. Returns
 * the function that removes the handlers.
 */
const killGroupOnInterrupt = (
  killGroup: (signal: NodeJS.Signals) => void,
  cleanupSync: () => void
): (() => void) => {
  const onExit = () => {
    killGroup("SIGKILL");
    cleanupSync();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    onExit();
    remove();
    // Re-raise so the default behavior (or Copybook's handler) still ends
    // the process, as Copybook's own handler does.
    process.kill(process.pid, signal);
  };
  const remove = () => {
    process.removeListener("exit", onExit);
    for (const signal of INTERRUPT_SIGNALS) {
      process.removeListener(signal, onSignal);
    }
  };
  process.once("exit", onExit);
  for (const signal of INTERRUPT_SIGNALS) {
    process.once(signal, onSignal);
  }
  return remove;
};

/**
 * Runs a command in its own process group with exactly `env`, killing the
 * group on timeout or when the eval is interrupted.
 */
const runProcess = (
  command: string,
  args: readonly string[],
  options: {
    cleanupSync?: () => void;
    cwd: string;
    env: Record<string, string>;
    onStdout?: (chunk: string) => void;
    timeoutMs: number;
  }
): Promise<ProcessResult> =>
  new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(command, args, {
      cwd: options.cwd,
      detached: true,
      env: processEnv(options.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutTruncated = false;
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      options.onStdout?.(chunk);
      const next = appendCapped(stdout, chunk);
      stdoutTruncated ||= next.length < stdout.length + chunk.length;
      stdout = next;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk);
    });

    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) {
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        // Already gone.
      }
    };
    const removeInterruptHandlers = killGroupOnInterrupt(
      killGroup,
      options.cleanupSync ?? (() => undefined)
    );
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref();
    }, options.timeoutMs);

    const finish = (exitCode: number | null, error?: Error) => {
      clearTimeout(timer);
      removeInterruptHandlers();
      resolve({
        durationMs: Math.round(performance.now() - started),
        exitCode,
        stderr: error ? `${stderr}${error.message}\n` : stderr,
        stdout,
        stdoutTruncated,
        timedOut,
      });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
  });

/**
 * The saved transcript: capped stdout, then the final `result` line if the
 * cap cut it off (so finalResultText still finds the answer), then stderr.
 */
const hubTranscript = (
  result: ProcessResult,
  resultLine: string | undefined,
  chargedNote: string | undefined
): string => {
  const parts = [result.stdout];
  if (result.stdoutTruncated && resultLine !== undefined) {
    parts.push(
      `\n--- stdout truncated; final result event ---\n${resultLine}\n`
    );
  }
  if (result.stderr !== "") {
    parts.push(`\n--- stderr ---\n${result.stderr}`);
  }
  if (chargedNote) {
    parts.push(`\n--- ${chargedNote} ---\n`);
  }
  return parts.join("");
};

/** Names an eval may give the hub agent through `extraEnv`. */
const EXTRA_ENV_NAME = /^SHADSCAN_EVAL_[A-Z0-9_]+$/;

/** `extraEnv`, after checking every name is an eval-only variable. */
const checkedExtraEnv = (
  extraEnv: Readonly<Record<string, string>>
): Record<string, string> => {
  for (const name of Object.keys(extraEnv)) {
    if (!EXTRA_ENV_NAME.test(name)) {
      throw new Error(
        `hubClaudeCode extraEnv only takes eval variables matching ${EXTRA_ENV_NAME}, not ${JSON.stringify(name)}.`
      );
    }
  }
  return { ...extraEnv };
};

/**
 * Claude Code through the Claude Hub, on Opus 5.5. Use instead of
 * Copybook's claudeCode(), which drops CLAUDE_CONFIG_DIR and cannot reach the
 * hub. Skips (with the reason on stderr) when it can't run safely here.
 *
 * A trial that reports no cost (a timeout, a crash, no result event) is
 * charged its full per-trial cap, so it still counts against --budget-usd.
 *
 * `extraEnv` gives the agent extra variables as explicit name and value
 * pairs (the handoff eval's harmless canary). They are never names for
 * Copybook to look up: Copybook copies every name in an adapter's `env`
 * from the host's process.env, so `env` stays exactly HUB_ENV. Names must
 * match EXTRA_ENV_NAME (`SHADSCAN_EVAL_*`); anything else throws, so a
 * credential can't be passed this way by mistake.
 */
const hubClaudeCode = (
  options: { extraEnv?: Readonly<Record<string, string>> } = {}
): AgentAdapter => {
  const extraEnv = checkedExtraEnv(options.extraEnv ?? {});
  return {
    available: () => {
      const reason = hubUnavailableReason();
      if (reason) {
        process.stderr.write(`${HUB_CLAUDE_NAME} skipped: ${reason}.\n`);
      }
      return Promise.resolve(reason === undefined);
    },
    env: HUB_ENV,
    name: HUB_CLAUDE_NAME,
    run: async (input): Promise<AgentRun> => {
      const profileDir = input.env.CLAUDE_CONFIG_DIR;
      if (!profileDir) {
        return {
          costUsd: 0,
          durationMs: 0,
          exitCode: 1,
          timedOut: false,
          transcript: "CLAUDE_CONFIG_DIR was not passed to the agent.\n",
        };
      }
      const configDir = await throwawayConfigDir(input.cwd, profileDir);
      const tracker = createResultTracker();
      let result: ProcessResult;
      try {
        result = await runProcess("claude", hubClaudeArgs(input, configDir), {
          cleanupSync: () =>
            rmSync(configDir, { force: true, recursive: true }),
          cwd: input.cwd,
          env: {
            ...strictEnv(input.env, ["ANTHROPIC_BASE_URL"]),
            ...extraEnv,
            CLAUDE_CONFIG_DIR: configDir,
          },
          onStdout: tracker.push,
          timeoutMs: input.timeoutMs,
        });
      } finally {
        await rm(configDir, { force: true, recursive: true });
      }
      const reported = tracker.cost();
      const costUsd = reported ?? trialCap(input);
      return {
        costUsd,
        durationMs: result.durationMs,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        transcript: hubTranscript(
          result,
          tracker.resultLine(),
          reported === undefined
            ? `no cost reported; charged the per-trial cap of $${costUsd} against the run budget`
            : undefined
        ),
      };
    },
    version: async () => {
      const result = await runProcess("claude", ["--version"], {
        cwd: REPO_ROOT,
        env: strictEnv(process.env, HUB_ENV),
        timeoutMs: 15_000,
      });
      const version =
        result.exitCode === 0 ? result.stdout.trim() : "unknown version";
      return `${version} ${HUB_CLAUDE_MODEL}`;
    },
  };
};

/**
 * The free, deterministic baseline: runs the prompt's embedded commands in
 * order with `bash -eo pipefail -c`, without an LLM, like Copybook's
 * literal(). Copybook's version runs through its own exec helper, which
 * always merges the host's npm_config_*, PIP_*, and UV_* variables back into
 * the environment; this one gives each command only the strict allowlist.
 */
const strictLiteral = (): AgentAdapter => ({
  available: () => Promise.resolve(true),
  name: "literal",
  run: async (input): Promise<AgentRun> => {
    const started = performance.now();
    let transcript = "";
    let exitCode = 0;
    let timedOut = false;
    for (const command of collectCommands(input.rendered)) {
      const result = await runProcess(
        "bash",
        ["-eo", "pipefail", "-c", command.text],
        {
          cwd: input.cwd,
          env: strictEnv(input.env),
          timeoutMs: input.timeoutMs,
        }
      );
      transcript += `$ ${command.text}\n${result.stdout}${result.stderr}\n`;
      timedOut ||= result.timedOut;
      if (result.exitCode !== 0 && exitCode === 0) {
        exitCode = result.exitCode ?? 1;
      }
    }
    return {
      costUsd: 0,
      durationMs: Math.round(performance.now() - started),
      exitCode,
      timedOut,
      transcript,
    };
  },
  version: () => Promise.resolve("1"),
});

/**
 * Wraps an agent for the sandbox: refuses to run outside containment (see
 * containment.mjs), reduces the environment to the strict allowlist plus the
 * agent's own declared variables, and runs the template setup (real
 * package.json files, `git init`, one commit) before the agent starts.
 */
const withTemplateSetup = (agent: AgentAdapter): AgentAdapter => ({
  ...agent,
  available: async () => {
    const problem = containmentProblem({ cwd: REPO_ROOT });
    if (problem) {
      process.stderr.write(`${agent.name} skipped: ${problem}.\n`);
      return false;
    }
    return await agent.available();
  },
  run: async (input) => {
    const env = strictEnv(input.env, agent.env ?? []);
    await prepareTemplate(input.cwd, env);
    return await agent.run({ ...input, env });
  },
});

/**
 * The agents every eval runs: the free `literal` baseline (the prompt's
 * embedded commands, run in order) and Claude Code on Opus 5.5 via the hub.
 */
const evalAgents = (): AgentAdapter[] => [
  withTemplateSetup(strictLiteral()),
  withTemplateSetup(hubClaudeCode()),
];

/**
 * Runs `check` after the template setup and before `agent`; when it returns
 * a reason, it throws, so the agent never starts (nothing is spent) and
 * Copybook fails the trial with that error without running its assertions.
 */
const withPreflight = (
  agent: AgentAdapter,
  check: (input: AgentInput) => string | undefined
): AgentAdapter => ({
  ...agent,
  run: async (input) => {
    const problem = check(input);
    if (problem !== undefined) {
      throw new Error(`preflight failed, agent not started: ${problem}`);
    }
    return await agent.run(input);
  },
});

/**
 * The agent's final answer: the `result` text of the last result event in a
 * stream-json transcript, or undefined for a transcript without one.
 */
const finalResultText = (transcript: string): string | undefined => {
  let answer: string | undefined;
  for (const line of transcript.split("\n")) {
    answer = parseResultEvent(line)?.result ?? answer;
  }
  return answer;
};

/** True for a Claude Code stream-json transcript (the hub agent's). */
const isStreamJson = (transcript: string): boolean => {
  const first = transcript.split("\n").find((line) => line.trim() !== "");
  if (!first?.startsWith("{")) {
    return false;
  }
  try {
    return typeof JSON.parse(first)?.type === "string";
  } catch {
    return false;
  }
};

export {
  createResultTracker,
  EVAL_DEFAULTS,
  EXTRA_ENV_NAME,
  evalAgents,
  finalResultText,
  HUB_CLAUDE_MODEL,
  HUB_CLAUDE_NAME,
  HUB_ENV,
  hubClaudeArgs,
  hubClaudeCode,
  hubUnavailableReason,
  isStreamJson,
  parseResultEvent,
  runProcess,
  strictLiteral,
  withPreflight,
  withTemplateSetup,
};
