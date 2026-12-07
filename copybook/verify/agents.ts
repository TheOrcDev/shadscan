import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  type AgentAdapter,
  type AgentInput,
  type AgentRun,
  literal,
} from "@copybook/cli";
import { prepareTemplate, processEnv, REPO_ROOT } from "./sandbox";

// Coding agents for Copybook-engine evals on Warchief. The agent under test
// is Claude Code on Opus 5.5 (decision D3), reached through the Claude Hub:
// the inherited CLAUDE_CONFIG_DIR profile's settings.json sets the hub's
// ANTHROPIC_BASE_URL and an apiKeyHelper. Each trial runs `claude --bare
// --settings <copy of that settings.json>` with CLAUDE_CONFIG_DIR pointed at a
// throwaway dir holding only that copy. No API key is ever read, passed, or
// stored here. Never imported by product code. See docs/copybook-evals.md.

/** The model the agent under test always runs on (decision D3). */
const HUB_CLAUDE_MODEL = "claude-opus-5-5";
const HUB_CLAUDE_NAME = "hub-claude-code";

/**
 * The only variables the hub adapter passes through, on top of Copybook's
 * base environment (HOME, LANG, PATH, TERM, TMPDIR, USER).
 */
const HUB_ENV = ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL"] as const;

/**
 * Names that may hold a credential. They are removed from the agent's
 * environment even if a fixture, a spec, or Copybook's npm_config_*
 * passthrough adds one.
 */
const CREDENTIAL_NAME =
  /api_?key|auth|token|secret|password|credential|cookie/i;

/** Defaults for real evals (slices 8 and 9); the smoke eval overrides trials. */
const EVAL_DEFAULTS = {
  maxCostUsd: 2,
  passRate: 0.67,
  timeoutMs: 15 * 60_000,
  trials: 3,
} as const;

const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
const KILL_GRACE_MS = 5000;

const onPath = (bin: string): boolean =>
  (process.env.PATH ?? "")
    .split(path.delimiter)
    .some((dir) => dir !== "" && existsSync(path.join(dir, bin)));

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();

/** True when REPO_ROOT is a linked worktree, not the main checkout. */
const inLinkedWorktree = (): boolean => {
  try {
    const gitDir = path.resolve(REPO_ROOT, git("rev-parse", "--git-dir"));
    const commonDir = path.resolve(
      REPO_ROOT,
      git("rev-parse", "--git-common-dir")
    );
    return gitDir !== commonDir;
  } catch {
    return false;
  }
};

/** Why the hub agent can't run here, or undefined when it can. */
const hubUnavailableReason = (): string | undefined => {
  if (process.env.GITHUB_ACTIONS === "true") {
    return "evals never run in GitHub Actions";
  }
  if (process.platform === "darwin") {
    return "evals run on Warchief, not on the Mac";
  }
  if (!inLinkedWorktree()) {
    return "run evals from a disposable git worktree, never the main checkout";
  }
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  if (!configDir) {
    return "CLAUDE_CONFIG_DIR is not set; run from a Claude Hub thread (--account hub) on Warchief";
  }
  if (!existsSync(path.join(configDir, "settings.json"))) {
    return "CLAUDE_CONFIG_DIR has no settings.json with the hub's base URL and key helper";
  }
  if (!onPath("claude")) {
    return "claude is not on PATH";
  }
  return undefined;
};

/**
 * A per-trial Claude config dir holding only a copy of the hub profile's
 * settings.json (the hub's base URL and key helper), next to the sandbox's
 * project so Copybook removes it with the sandbox. Claude Code writes session
 * state into its config dir (.claude.json, sessions, backups, spilled tool
 * results), which must not land in the real hub profile, and the agent under
 * test sees this path instead of the profile's.
 */
const throwawayConfigDir = async (
  cwd: string,
  profileDir: string
): Promise<string> => {
  const dir = await mkdtemp(path.join(path.dirname(cwd), "claude-config-"));
  await copyFile(
    path.join(profileDir, "settings.json"),
    path.join(dir, "settings.json")
  );
  return dir;
};

/** The agent's environment: Copybook's input minus anything credential-like. */
const agentEnv = (env: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => !CREDENTIAL_NAME.test(name))
  );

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
  path.join(configDir, "settings.json"),
  "--model",
  HUB_CLAUDE_MODEL,
  ...(input.maxCostUsd === undefined
    ? []
    : ["--max-budget-usd", String(input.maxCostUsd)]),
];

const RESULT_EVENT_MARKER = '"type":"result"';

/** total_cost_usd from one stream-json line, if it is a result event. */
const lineCost = (line: string): number | undefined => {
  if (!line.includes(RESULT_EVENT_MARKER)) {
    return undefined;
  }
  try {
    const event = JSON.parse(line) as { total_cost_usd?: unknown };
    return typeof event.total_cost_usd === "number"
      ? event.total_cost_usd
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Reads total_cost_usd from the full stream as it arrives, so the cost is
 * known even when the kept transcript is capped before the result event.
 * Copybook counts a missing cost as zero against the run budget.
 */
const createCostTracker = () => {
  let pending = "";
  let cost: number | undefined;
  const take = (line: string) => {
    cost = lineCost(line) ?? cost;
  };
  return {
    cost: (): number | undefined => {
      take(pending);
      pending = "";
      return cost;
    },
    push: (chunk: string): void => {
      const lines = `${pending}${chunk}`.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        take(line);
      }
    },
  };
};

interface ProcessResult {
  durationMs: number;
  exitCode: number | null;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

const appendCapped = (current: string, chunk: string): string =>
  current.length >= MAX_TRANSCRIPT_BYTES
    ? current
    : current + chunk.slice(0, MAX_TRANSCRIPT_BYTES - current.length);

const INTERRUPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Kills a detached process group if this process exits or is interrupted
 * before the group finishes. Copybook's own cleanup only covers children it
 * spawned. Returns the function that removes the handlers.
 */
const killGroupOnInterrupt = (
  killGroup: (signal: NodeJS.Signals) => void
): (() => void) => {
  const onExit = () => killGroup("SIGKILL");
  const onSignal = (signal: NodeJS.Signals) => {
    killGroup("SIGKILL");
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
 * Runs a command in its own process group, killing the group on timeout or
 * when the eval is interrupted.
 */
const runProcess = (
  command: string,
  args: readonly string[],
  options: {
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
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      options.onStdout?.(chunk);
      stdout = appendCapped(stdout, chunk);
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
    const removeInterruptHandlers = killGroupOnInterrupt(killGroup);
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
        timedOut,
      });
    };
    child.on("error", (error) => finish(null, error));
    child.on("close", (code) => finish(code));
  });

/**
 * Claude Code through the Claude Hub, on Opus 5.5. Use instead of
 * Copybook's claudeCode(), which drops CLAUDE_CONFIG_DIR and cannot reach the
 * hub. Skips (with the reason on stderr) when it can't run safely here.
 */
const hubClaudeCode = (): AgentAdapter => ({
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
        durationMs: 0,
        exitCode: 1,
        timedOut: false,
        transcript: "CLAUDE_CONFIG_DIR was not passed to the agent.\n",
      };
    }
    const configDir = await throwawayConfigDir(input.cwd, profileDir);
    const costTracker = createCostTracker();
    let result: ProcessResult;
    try {
      result = await runProcess("claude", hubClaudeArgs(input, configDir), {
        cwd: input.cwd,
        env: { ...agentEnv(input.env), CLAUDE_CONFIG_DIR: configDir },
        onStdout: costTracker.push,
        timeoutMs: input.timeoutMs,
      });
    } finally {
      await rm(configDir, { force: true, recursive: true });
    }
    const costUsd = costTracker.cost();
    return {
      ...(costUsd === undefined ? {} : { costUsd }),
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      transcript:
        result.stderr === ""
          ? result.stdout
          : `${result.stdout}\n--- stderr ---\n${result.stderr}`,
    };
  },
  version: async () => {
    const result = await runProcess("claude", ["--version"], {
      cwd: REPO_ROOT,
      env: agentEnv(
        Object.fromEntries(
          Object.entries(process.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        )
      ),
      timeoutMs: 15_000,
    });
    const version =
      result.exitCode === 0 ? result.stdout.trim() : "unknown version";
    return `${version} ${HUB_CLAUDE_MODEL}`;
  },
});

/**
 * Runs the template setup (real package.json files, `git init`, one commit)
 * in the trial's sandbox before the agent starts.
 */
const withTemplateSetup = (agent: AgentAdapter): AgentAdapter => ({
  ...agent,
  run: async (input) => {
    await prepareTemplate(input.cwd, input.env);
    return agent.run(input);
  },
});

/**
 * The agents every eval runs: the free `literal` baseline (the prompt's
 * embedded commands, run in order) and Claude Code on Opus 5.5 via the hub.
 */
const evalAgents = (): AgentAdapter[] => [
  withTemplateSetup(literal()),
  withTemplateSetup(hubClaudeCode()),
];

/**
 * The agent's final answer: the `result` text of the last result event in a
 * stream-json transcript, or undefined for a transcript without one (such as
 * the literal agent's command output).
 */
const finalResultText = (transcript: string): string | undefined => {
  const line = transcript
    .split("\n")
    .findLast((item) => item.includes(RESULT_EVENT_MARKER));
  if (!line) {
    return undefined;
  }
  try {
    const event = JSON.parse(line) as { result?: unknown };
    return typeof event.result === "string" ? event.result : undefined;
  } catch {
    return undefined;
  }
};

export {
  agentEnv,
  createCostTracker,
  EVAL_DEFAULTS,
  evalAgents,
  finalResultText,
  HUB_CLAUDE_MODEL,
  HUB_CLAUDE_NAME,
  HUB_ENV,
  hubClaudeArgs,
  hubClaudeCode,
  runProcess,
  withTemplateSetup,
};
