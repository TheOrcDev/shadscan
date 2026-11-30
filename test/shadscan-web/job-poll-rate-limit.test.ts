import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseRateLimitRule } from "../../lib/rate-limit/database";
import {
  checkDatabaseWebJobPollRateLimit,
  checkMemoryWebJobPollRateLimit,
  resetMemoryWebJobPollRateLimits,
  WEB_JOB_POLL_RATE_LIMITS,
} from "../../lib/shadscan-web/job-poll-rate-limit";
import { hashScanJobToken } from "../../lib/shadscan-web/scan-jobs";

const NOW = Date.parse("2026-07-22T10:00:00.000Z");
const TOKEN = "a".repeat(64);

afterEach(() => {
  resetMemoryWebJobPollRateLimits();
});

describe("queued scan poll rate limit", () => {
  it("caps polls for one bearer token", () => {
    const input = { clientAddress: "203.0.113.4", jobToken: TOKEN };
    for (
      let index = 0;
      index < WEB_JOB_POLL_RATE_LIMITS.pollTokenShort.limit;
      index += 1
    ) {
      checkMemoryWebJobPollRateLimit(input, NOW);
    }

    expect(() => checkMemoryWebJobPollRateLimit(input, NOW)).toThrow(
      expect.objectContaining({
        code: "RATE_LIMITED",
        retryable: true,
        retryAfterSeconds: expect.any(Number),
      })
    );
    expect(() =>
      checkMemoryWebJobPollRateLimit(
        { clientAddress: "203.0.113.4", jobToken: "b".repeat(64) },
        NOW
      )
    ).not.toThrow();
  });

  it("caps polls for one client across rotated tokens", () => {
    const clientAddress = "198.51.100.7";
    for (
      let index = 0;
      index < WEB_JOB_POLL_RATE_LIMITS.pollClientShort.limit;
      index += 1
    ) {
      checkMemoryWebJobPollRateLimit(
        { clientAddress, jobToken: index.toString(16).padStart(64, "0") },
        NOW
      );
    }

    expect(() =>
      checkMemoryWebJobPollRateLimit(
        { clientAddress, jobToken: "c".repeat(64) },
        NOW
      )
    ).toThrow(expect.objectContaining({ code: "RATE_LIMITED" }));
  });

  it("stores neither the bearer token nor its access hash", async () => {
    let capturedRules: readonly DatabaseRateLimitRule[] = [];
    const consume = vi.fn((rules: readonly DatabaseRateLimitRule[]) => {
      capturedRules = rules;
      return Promise.resolve(
        rules.map((rule) => ({
          allowed: true,
          limit: rule.maxRequests,
          name: rule.name,
          remaining: rule.maxRequests - 1,
          resetAt: NOW + rule.windowMs,
        }))
      );
    });

    await checkDatabaseWebJobPollRateLimit(
      { clientAddress: "203.0.113.4", jobToken: TOKEN },
      NOW,
      consume
    );

    const identities = capturedRules.map((rule) => rule.identityHash);
    expect(identities).toHaveLength(2);
    expect(identities).not.toContain(TOKEN);
    expect(identities).not.toContain(hashScanJobToken(TOKEN));
    expect(capturedRules.map((rule) => rule.bucket).sort()).toEqual([
      "web-job-poll-client-short",
      "web-job-poll-token-short",
    ]);
  });

  it("returns a retryable throttle error from the database limiter", async () => {
    const consume = vi.fn((rules: readonly DatabaseRateLimitRule[]) =>
      Promise.resolve(
        rules.map((rule) => ({
          allowed: rule.name !== "pollTokenShort",
          limit: rule.maxRequests,
          name: rule.name,
          remaining: 0,
          resetAt: NOW + 12_000,
        }))
      )
    );

    await expect(
      checkDatabaseWebJobPollRateLimit(
        { clientAddress: "203.0.113.4", jobToken: TOKEN },
        NOW,
        consume
      )
    ).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 12 });
  });

  it("fails closed when the database limiter is unavailable", async () => {
    await expect(
      checkDatabaseWebJobPollRateLimit(
        { clientAddress: "203.0.113.4", jobToken: TOKEN },
        NOW,
        () => Promise.reject(new Error("database unavailable"))
      )
    ).rejects.toMatchObject({
      code: "SERVICE_NOT_CONFIGURED",
      retryable: true,
    });
  });
});
