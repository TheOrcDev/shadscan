import { describe, expect, it } from "vitest";
import {
  parseRetryAfterMs,
  planNextQueuedScanPoll,
  QUEUED_SCAN_INITIAL_POLL_MS,
  QUEUED_SCAN_MAX_POLL_MS,
  QUEUED_SCAN_MAX_WAIT_MS,
  QUEUED_SCAN_WAIT_EXCEEDED_ERROR,
} from "../../lib/shadscan-web/queued-scan-polling";

const getDelay = (plan: ReturnType<typeof planNextQueuedScanPoll>): number => {
  if (plan.kind !== "poll") {
    throw new Error("Expected another poll.");
  }
  return plan.delayMs;
};

describe("queued scan polling", () => {
  it("backs off exponentially up to the polling cap", () => {
    const delays = Array.from({ length: 10 }, (_value, attempt) =>
      getDelay(
        planNextQueuedScanPoll({ attempt, elapsedMs: 0, pollAfterMs: 1500 })
      )
    );

    expect(delays[0]).toBe(QUEUED_SCAN_INITIAL_POLL_MS);
    for (let index = 1; index < delays.length; index += 1) {
      expect(delays[index]).toBeGreaterThanOrEqual(delays[index - 1] ?? 0);
    }
    expect(delays.at(-1)).toBe(QUEUED_SCAN_MAX_POLL_MS);
    expect(Math.max(...delays)).toBe(QUEUED_SCAN_MAX_POLL_MS);
  });

  it("keeps a full wait within the per-token server poll budget", () => {
    let elapsedMs = 0;
    let polls = 0;
    for (;;) {
      const plan = planNextQueuedScanPoll({ attempt: polls, elapsedMs });
      if (plan.kind === "timeout") {
        break;
      }
      elapsedMs += plan.delayMs;
      polls += 1;
    }

    expect(elapsedMs).toBe(QUEUED_SCAN_MAX_WAIT_MS);
    expect(polls).toBeLessThan(80);
  });

  it("honors a longer Retry-After without exceeding the maximum wait", () => {
    expect(
      getDelay(
        planNextQueuedScanPoll({
          attempt: 0,
          elapsedMs: 0,
          retryAfterMs: 30_000,
        })
      )
    ).toBe(30_000);
    expect(
      getDelay(
        planNextQueuedScanPoll({
          attempt: 0,
          elapsedMs: QUEUED_SCAN_MAX_WAIT_MS - 2000,
          retryAfterMs: 30_000,
        })
      )
    ).toBe(2000);
  });

  it("stops with a retryable error once the maximum wait elapses", () => {
    expect(
      planNextQueuedScanPoll({
        attempt: 3,
        elapsedMs: QUEUED_SCAN_MAX_WAIT_MS,
      })
    ).toEqual({ kind: "timeout" });
    expect(QUEUED_SCAN_WAIT_EXCEEDED_ERROR).toMatchObject({
      code: "SCAN_TIMEOUT",
      retryable: true,
    });
  });

  it("parses only positive integer Retry-After seconds", () => {
    expect(parseRetryAfterMs("5")).toBe(5000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("0")).toBeUndefined();
    expect(parseRetryAfterMs("soon")).toBeUndefined();
    expect(parseRetryAfterMs("999999")).toBe(86_400_000);
  });
});
