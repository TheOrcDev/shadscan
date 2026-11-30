import { z } from "zod";
import { getClientAddress } from "@/lib/shadscan-web/client-address";
import { WebScanJobPollResponseSchema } from "@/lib/shadscan-web/contracts";
import { WebScanServiceError } from "@/lib/shadscan-web/errors";
import { enforceWebJobPollRateLimit } from "@/lib/shadscan-web/job-poll-rate-limit";
import { getScanJobStatus } from "@/lib/shadscan-web/scan-jobs";

const JobIdSchema = z.string().uuid();
const JobTokenSchema = z.string().regex(/^[a-f0-9]{64}$/);
const BEARER_PREFIX = "Bearer ";
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
} as const;

const getBearerToken = (request: Request): string | undefined => {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith(BEARER_PREFIX)) {
    return;
  }
  const token = authorization.slice(BEARER_PREFIX.length);
  return JobTokenSchema.safeParse(token).success ? token : undefined;
};

const createUnavailableResponse = (): Response =>
  Response.json(
    { error: "Queued scan status is temporarily unavailable." },
    {
      headers: { ...RESPONSE_HEADERS, "Retry-After": "3" },
      status: 503,
    }
  );

const createRateLimitedResponse = (error: WebScanServiceError): Response =>
  Response.json(
    { error: error.message },
    {
      headers: {
        ...RESPONSE_HEADERS,
        "Retry-After": String(error.retryAfterSeconds ?? 1),
      },
      status: 429,
    }
  );

export async function GET(
  request: Request,
  context: RouteContext<"/api/scan-jobs/[jobId]">
): Promise<Response> {
  const { jobId: jobIdInput } = await context.params;
  const jobId = JobIdSchema.safeParse(jobIdInput);
  const jobToken = getBearerToken(request);
  if (!(jobId.success && jobToken)) {
    return Response.json(
      { error: "Queued scan not found." },
      { headers: RESPONSE_HEADERS, status: 404 }
    );
  }

  try {
    await enforceWebJobPollRateLimit({
      clientAddress: getClientAddress(request.headers),
      jobToken,
    });
  } catch (error) {
    return error instanceof WebScanServiceError && error.code === "RATE_LIMITED"
      ? createRateLimitedResponse(error)
      : createUnavailableResponse();
  }

  try {
    const status = await getScanJobStatus(jobId.data, jobToken);
    if (!status) {
      return Response.json(
        { error: "Queued scan not found." },
        { headers: RESPONSE_HEADERS, status: 404 }
      );
    }
    return Response.json(WebScanJobPollResponseSchema.parse(status), {
      headers: RESPONSE_HEADERS,
    });
  } catch {
    return createUnavailableResponse();
  }
}
