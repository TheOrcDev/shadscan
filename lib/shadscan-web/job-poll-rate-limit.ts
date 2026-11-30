import {
  consumeDatabaseRateLimits,
  hashRateLimitIdentity,
} from "../rate-limit/database";
import {
  consumeMemoryRateLimits,
  type MemoryRateLimitStore,
} from "../rate-limit/memory";
import { WebScanServiceError } from "./errors";
import { getClientRateLimitKey } from "./rate-limit";

/**
 * Queued-scan status polls are cheap individually but each costs one Neon
 * round trip. A well-behaved tab with capped backoff stays far below the
 * per-token budget for its whole client-side wait; the per-client budget
 * bounds callers that rotate tokens or open many tabs.
 */
const WEB_JOB_POLL_RATE_LIMITS = {
  pollClientShort: {
    bucket: "web-job-poll-client-short",
    limit: 600,
    scope: "client",
    windowMs: 600_000,
  },
  pollTokenShort: {
    bucket: "web-job-poll-token-short",
    limit: 150,
    scope: "token",
    windowMs: 600_000,
  },
} as const;

type WebJobPollRateLimitName = keyof typeof WEB_JOB_POLL_RATE_LIMITS;

interface WebJobPollRateLimitInput {
  clientAddress: string;
  jobToken: string;
}

const jobPollMemoryWindows: MemoryRateLimitStore = new Map();
const RATE_LIMIT_NAMES = Object.keys(
  WEB_JOB_POLL_RATE_LIMITS
) as WebJobPollRateLimitName[];

// Never store the bearer token or its access hash; use a separate digest.
const getTokenRateLimitKey = (jobToken: string): string =>
  hashRateLimitIdentity("web-job-poll-token", jobToken);

const getIdentity = (
  name: WebJobPollRateLimitName,
  clientKey: string,
  tokenKey: string
): string =>
  WEB_JOB_POLL_RATE_LIMITS[name].scope === "client" ? clientKey : tokenKey;

const throwJobPollRateLimit = (resetAt: number, now: number): never => {
  const retryAfterSeconds = Math.max(
    1,
    Math.min(86_400, Math.ceil((resetAt - now) / 1000))
  );
  throw new WebScanServiceError(
    `Too many queued-scan status requests. Try again in ${retryAfterSeconds} seconds.`,
    {
      code: "RATE_LIMITED",
      retryable: true,
      retryAfterSeconds,
    }
  );
};

const throwFirstDenied = (
  decisions: readonly { allowed: boolean; resetAt: number }[],
  now: number
): void => {
  const denied = decisions
    .filter((decision) => !decision.allowed)
    .sort((left, right) => right.resetAt - left.resetAt)[0];
  if (denied) {
    throwJobPollRateLimit(denied.resetAt, now);
  }
};

const checkMemoryWebJobPollRateLimit = (
  input: WebJobPollRateLimitInput,
  now = Date.now()
): void => {
  const clientKey = getClientRateLimitKey(input.clientAddress);
  const tokenKey = getTokenRateLimitKey(input.jobToken);
  const decisions = consumeMemoryRateLimits(
    jobPollMemoryWindows,
    RATE_LIMIT_NAMES.map((name) => {
      const rule = WEB_JOB_POLL_RATE_LIMITS[name];
      return {
        key: `${rule.bucket}:${getIdentity(name, clientKey, tokenKey)}`,
        limit: rule.limit,
        name,
        windowMs: rule.windowMs,
      };
    }),
    now
  );
  throwFirstDenied(decisions, now);
};

const checkDatabaseWebJobPollRateLimit = async (
  input: WebJobPollRateLimitInput,
  now = Date.now(),
  consume: typeof consumeDatabaseRateLimits = consumeDatabaseRateLimits
): Promise<void> => {
  try {
    const clientKey = getClientRateLimitKey(input.clientAddress);
    const tokenKey = getTokenRateLimitKey(input.jobToken);
    const decisions = await consume(
      RATE_LIMIT_NAMES.map((name) => {
        const rule = WEB_JOB_POLL_RATE_LIMITS[name];
        return {
          bucket: rule.bucket,
          identityHash: getIdentity(name, clientKey, tokenKey),
          maxRequests: rule.limit,
          name,
          windowMs: rule.windowMs,
        };
      })
    );
    throwFirstDenied(decisions, now);
  } catch (error) {
    if (error instanceof WebScanServiceError) {
      throw error;
    }
    throw new WebScanServiceError(
      "The web scanner is temporarily unavailable. Try again shortly.",
      {
        cause: error,
        code: "SERVICE_NOT_CONFIGURED",
        retryable: true,
      }
    );
  }
};

const enforceWebJobPollRateLimit = (
  input: WebJobPollRateLimitInput
): Promise<void> => {
  const configuredMode = process.env.SHADSCAN_WEB_RATE_LIMIT_MODE;
  const useMemory =
    process.env.NODE_ENV !== "production" && configuredMode !== "database";
  if (useMemory) {
    checkMemoryWebJobPollRateLimit(input);
    return Promise.resolve();
  }
  return checkDatabaseWebJobPollRateLimit(input);
};

const resetMemoryWebJobPollRateLimits = (): void => {
  jobPollMemoryWindows.clear();
};

export type { WebJobPollRateLimitInput, WebJobPollRateLimitName };
export {
  checkDatabaseWebJobPollRateLimit,
  checkMemoryWebJobPollRateLimit,
  enforceWebJobPollRateLimit,
  resetMemoryWebJobPollRateLimits,
  WEB_JOB_POLL_RATE_LIMITS,
};
