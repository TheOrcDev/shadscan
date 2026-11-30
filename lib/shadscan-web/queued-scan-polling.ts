import type { WebScanError } from "./types";

/** The browser stops waiting on one queued scan after ten minutes. */
const QUEUED_SCAN_MAX_WAIT_MS = 600_000;
const QUEUED_SCAN_INITIAL_POLL_MS = 1500;
const QUEUED_SCAN_MAX_POLL_MS = 10_000;
const QUEUED_SCAN_BACKOFF_FACTOR = 1.5;
const MAX_RETRY_AFTER_SECONDS = 86_400;

const QUEUED_SCAN_WAIT_EXCEEDED_ERROR = {
  code: "SCAN_TIMEOUT",
  message:
    "The queued scan is taking longer than expected. Try again, or run the scan locally.",
  retryable: true,
} as const satisfies WebScanError;

interface QueuedScanPollInput {
  /** Number of polls already scheduled for this job. */
  attempt: number;
  elapsedMs: number;
  /** The server's suggested interval from the last status response. */
  pollAfterMs?: number;
  /** A `Retry-After` delay from a throttled or unavailable response. */
  retryAfterMs?: number;
}

type QueuedScanPollPlan =
  | { delayMs: number; kind: "poll" }
  | { kind: "timeout" };

/**
 * Plans the next status poll with capped exponential backoff. Server and
 * `Retry-After` hints can only lengthen the interval, and no poll is
 * scheduled past the maximum client-side wait.
 */
const planNextQueuedScanPoll = ({
  attempt,
  elapsedMs,
  pollAfterMs = 0,
  retryAfterMs = 0,
}: QueuedScanPollInput): QueuedScanPollPlan => {
  const remainingMs = QUEUED_SCAN_MAX_WAIT_MS - elapsedMs;
  if (remainingMs <= 0) {
    return { kind: "timeout" };
  }

  const backoffMs = Math.min(
    QUEUED_SCAN_MAX_POLL_MS,
    QUEUED_SCAN_INITIAL_POLL_MS * QUEUED_SCAN_BACKOFF_FACTOR ** attempt
  );
  const intervalMs = Math.min(
    QUEUED_SCAN_MAX_POLL_MS,
    Math.max(pollAfterMs, backoffMs)
  );
  return {
    delayMs: Math.ceil(
      Math.min(remainingMs, Math.max(retryAfterMs, intervalMs))
    ),
    kind: "poll",
  };
};

const parseRetryAfterMs = (value: string | null): number | undefined => {
  if (!value) {
    return;
  }
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds > 0
    ? Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1000
    : undefined;
};

export type { QueuedScanPollInput, QueuedScanPollPlan };
export {
  parseRetryAfterMs,
  planNextQueuedScanPoll,
  QUEUED_SCAN_INITIAL_POLL_MS,
  QUEUED_SCAN_MAX_POLL_MS,
  QUEUED_SCAN_MAX_WAIT_MS,
  QUEUED_SCAN_WAIT_EXCEEDED_ERROR,
};
