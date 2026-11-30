import { z } from "zod";
import type { HostedScanResponse } from "../shadscan-api/contracts";
import {
  GitHubSourceSchema,
  HostedScanCategorySchema,
  PortableSubdirectorySchema,
} from "../shadscan-api/contracts";
import { HostedScanError } from "../shadscan-api/errors";
import type { WebAsyncConfig } from "./async-config";
import type { ScanCacheIdentity } from "./scan-cache";
import {
  createScanJob,
  getScanJobIdempotencyKey,
  JOB_POLL_AFTER_MS,
  recordScanJobDispatchFailure,
  type ScanJobCreation,
} from "./scan-jobs";
import { sendQueueMessage } from "./vercel-queue";

const ASYNC_SCAN_MESSAGE_SCHEMA_VERSION = 1;
const ASYNC_SCAN_TOPIC = "shadscan-scans";
const QUEUE_FAILURE_ERROR = {
  code: "SERVICE_NOT_CONFIGURED",
  message: "The queued scanner is temporarily unavailable. Try again shortly.",
  retryable: true,
} as const;

const ImmutableGitHubScanInputSchema = z
  .object({
    cacheKey: z.string().regex(/^[a-f0-9]{64}$/),
    category: HostedScanCategorySchema.optional(),
    commitSha: z.string().regex(/^[a-f0-9]{40}$/),
    jobId: z.string().uuid(),
    projectPath: PortableSubdirectorySchema,
    // Reuse the synchronous owner/repository validator because the value is
    // interpolated into GitHub API URLs.
    repository: GitHubSourceSchema.shape.repository,
    schemaVersion: z.literal(ASYNC_SCAN_MESSAGE_SCHEMA_VERSION),
  })
  .strict();

type ImmutableGitHubScanInput = z.infer<typeof ImmutableGitHubScanInputSchema>;

interface ScanDispatchInput {
  asyncConfig: WebAsyncConfig;
  cacheIdentity: ScanCacheIdentity;
  category?: ImmutableGitHubScanInput["category"];
  commitSha: string;
  executeSynchronously: () => Promise<HostedScanResponse>;
  projectPath: string;
  repository: string;
}

type ScanDispatchResult =
  | { kind: "completed"; result: HostedScanResponse }
  | {
      jobId: string;
      jobToken: string;
      kind: "queued";
      pollAfterMs: number;
    };

interface ScanDispatcher {
  dispatch(input: ScanDispatchInput): Promise<ScanDispatchResult>;
}

type QueueSender = typeof sendQueueMessage;
type ScanJobCreator = typeof createScanJob;
type ScanJobDispatchFailureRecorder = typeof recordScanJobDispatchFailure;

class SynchronousScanDispatcher implements ScanDispatcher {
  async dispatch(input: ScanDispatchInput): Promise<ScanDispatchResult> {
    return {
      kind: "completed",
      result: await input.executeSynchronously(),
    };
  }
}

class VercelQueueScanDispatcher implements ScanDispatcher {
  readonly #createJob: ScanJobCreator;
  readonly #recordFailure: ScanJobDispatchFailureRecorder;
  readonly #sendMessage: QueueSender;

  constructor(
    sendMessage: QueueSender = sendQueueMessage,
    createJob: ScanJobCreator = createScanJob,
    recordFailure: ScanJobDispatchFailureRecorder = recordScanJobDispatchFailure
  ) {
    this.#sendMessage = sendMessage;
    this.#createJob = createJob;
    this.#recordFailure = recordFailure;
  }

  async dispatch(input: ScanDispatchInput): Promise<ScanDispatchResult> {
    const job = await this.#createJob(
      input.cacheIdentity,
      input.asyncConfig.jobTtlSeconds
    );
    const message = createQueueMessage(input, job);

    if (job.state !== "completed") {
      try {
        // Vercel Queues accepts but drops a repeated idempotency key for
        // min(retention, 24h). Every reset gets a new generation so a
        // resubmitted job is never deduplicated against its consumed message.
        await this.#sendMessage(ASYNC_SCAN_TOPIC, message, {
          idempotencyKey: getScanJobIdempotencyKey(job),
          retentionSeconds: input.asyncConfig.jobTtlSeconds,
        });
      } catch (error) {
        // A request that only joined an existing dispatch leaves the shared
        // job alone; the fenced SQL also refuses once any delivery was seen.
        if (job.dispatchOwner) {
          await this.#recordFailure(
            job.jobId,
            job.dispatchGeneration,
            QUEUE_FAILURE_ERROR
          );
        }
        throw new HostedScanError(
          "The asynchronous scan could not be queued.",
          {
            cause: error,
            code: "ASYNC_QUEUE_UNAVAILABLE",
            retryable: true,
            status: 503,
          }
        );
      }
    }

    return {
      jobId: job.jobId,
      jobToken: job.jobToken,
      kind: "queued",
      pollAfterMs: JOB_POLL_AFTER_MS,
    };
  }
}

const createQueueMessage = (
  input: ScanDispatchInput,
  job: ScanJobCreation
): ImmutableGitHubScanInput =>
  ImmutableGitHubScanInputSchema.parse({
    cacheKey: job.descriptor.cacheKey,
    category: input.category,
    commitSha: input.commitSha,
    jobId: job.jobId,
    projectPath: input.projectPath,
    repository: input.repository,
    schemaVersion: ASYNC_SCAN_MESSAGE_SCHEMA_VERSION,
  });

export type {
  ImmutableGitHubScanInput,
  QueueSender,
  ScanDispatcher,
  ScanDispatchInput,
  ScanDispatchResult,
};
export {
  ASYNC_SCAN_MESSAGE_SCHEMA_VERSION,
  ASYNC_SCAN_TOPIC,
  ImmutableGitHubScanInputSchema,
  SynchronousScanDispatcher,
  VercelQueueScanDispatcher,
};
