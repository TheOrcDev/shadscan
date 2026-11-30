import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebScanServiceError } from "../../lib/shadscan-web/errors";

const mocks = vi.hoisted(() => ({
  enforceRateLimit: vi.fn(),
  getStatus: vi.fn(),
}));

vi.mock("@/lib/shadscan-web/scan-jobs", () => ({
  getScanJobStatus: mocks.getStatus,
}));
vi.mock("@/lib/shadscan-web/job-poll-rate-limit", () => ({
  enforceWebJobPollRateLimit: mocks.enforceRateLimit,
}));
vi.mock(
  "@/lib/shadscan-web/contracts",
  () => import("../../lib/shadscan-web/contracts")
);
vi.mock(
  "@/lib/shadscan-web/errors",
  () => import("../../lib/shadscan-web/errors")
);
vi.mock(
  "@/lib/shadscan-web/client-address",
  () => import("../../lib/shadscan-web/client-address")
);

const { GET } = await import("../../app/api/scan-jobs/[jobId]/route");

const JOB_ID = "9e83046c-84aa-4da2-a9ef-ec2b38f7058e";
const JOB_TOKEN = "a".repeat(64);
const createContext = (jobId = JOB_ID) => ({
  params: Promise.resolve({ jobId }),
});

beforeEach(() => {
  mocks.getStatus.mockReset();
  mocks.enforceRateLimit.mockReset();
  mocks.enforceRateLimit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("queued scan status route", () => {
  it("rejects malformed bearer credentials without touching Neon", async () => {
    const response = await GET(
      new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
        headers: { Authorization: "Bearer invalid" },
      }),
      createContext()
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(mocks.getStatus).not.toHaveBeenCalled();
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
  });

  it("rate limits polling per client and token before reading Neon", async () => {
    mocks.enforceRateLimit.mockRejectedValue(
      new WebScanServiceError("Too many queued-scan status requests.", {
        code: "RATE_LIMITED",
        retryAfterSeconds: 42,
        retryable: true,
      })
    );

    const response = await GET(
      new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
        headers: {
          Authorization: `Bearer ${JOB_TOKEN}`,
          "x-forwarded-for": "203.0.113.4, 198.51.100.2",
        },
      }),
      createContext()
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      clientAddress: "203.0.113.4",
      jobToken: JOB_TOKEN,
    });
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  it("keys production polls only by the Vercel-supplied client address", async () => {
    vi.stubEnv("NODE_ENV", "production");
    mocks.getStatus.mockResolvedValue({ pollAfterMs: 1500, status: "running" });

    const pollWithHeaders = (headers: Record<string, string>) =>
      GET(
        new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
          headers: { Authorization: `Bearer ${JOB_TOKEN}`, ...headers },
        }),
        createContext()
      );

    await pollWithHeaders({
      "x-forwarded-for": "198.51.100.9",
      "x-real-ip": "198.51.100.10",
      "x-vercel-forwarded-for": "203.0.113.4",
    });
    await pollWithHeaders({
      "x-forwarded-for": "198.51.100.9, 203.0.113.4",
      "x-real-ip": "198.51.100.10",
    });

    expect(mocks.enforceRateLimit).toHaveBeenNthCalledWith(1, {
      clientAddress: "203.0.113.4",
      jobToken: JOB_TOKEN,
    });
    expect(mocks.enforceRateLimit).toHaveBeenNthCalledWith(2, {
      clientAddress: "unknown",
      jobToken: JOB_TOKEN,
    });
  });

  it("fails closed when the poll limiter is unavailable", async () => {
    mocks.enforceRateLimit.mockRejectedValue(
      new WebScanServiceError("The web scanner is temporarily unavailable.", {
        code: "SERVICE_NOT_CONFIGURED",
        retryable: true,
      })
    );

    const response = await GET(
      new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
        headers: { Authorization: `Bearer ${JOB_TOKEN}` },
      }),
      createContext()
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("3");
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  it("returns an opaque, non-cacheable running status", async () => {
    mocks.getStatus.mockResolvedValue({
      pollAfterMs: 1500,
      status: "running",
    });

    const response = await GET(
      new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
        headers: { Authorization: `Bearer ${JOB_TOKEN}` },
      }),
      createContext()
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      pollAfterMs: 1500,
      status: "running",
    });
    expect(mocks.getStatus).toHaveBeenCalledWith(JOB_ID, JOB_TOKEN);
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
  });

  it("fails closed when durable status cannot be read", async () => {
    mocks.getStatus.mockRejectedValue(new Error("database unavailable"));

    const response = await GET(
      new Request(`https://shadscan.com/api/scan-jobs/${JOB_ID}`, {
        headers: { Authorization: `Bearer ${JOB_TOKEN}` },
      }),
      createContext()
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("3");
  });
});
