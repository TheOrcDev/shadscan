import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { getDatabase } from "../db/client";
import { WebScanErrorSchema, WebScanJobPollResponseSchema } from "./contracts";
import {
  createScanCacheDescriptor,
  hydrateCachedScanResponse,
  type ScanCacheDescriptor,
  type ScanCacheIdentity,
} from "./scan-cache";
import type { WebScanError, WebScanJobPollResponse } from "./types";

const JOB_POLL_AFTER_MS = 1500;
const JOB_LEASE_SECONDS = 300;
const JOB_STATES = ["completed", "failed", "queued", "running"] as const;
const CLAIM_ACTIONS = ["busy", "claimed", "completed", "terminal"] as const;

interface ScanJobCreation {
  descriptor: ScanCacheDescriptor;
  /** Increments whenever a terminal, expired, or stalled job is reset. */
  dispatchGeneration: number;
  /** True when this request inserted or reset the job for a new dispatch. */
  dispatchOwner: boolean;
  jobId: string;
  jobToken: string;
  state: (typeof JOB_STATES)[number];
}

/**
 * Identifies one claimed run. Resets restart attempts at zero, so the
 * dispatch generation is required to tell runs from different resets apart.
 */
interface ScanJobFence {
  attempts: number;
  dispatchGeneration: number;
}

interface ScanJobClaim extends ScanJobFence {
  action: (typeof CLAIM_ACTIONS)[number];
  cacheKey: string;
}

interface ScanJobLimits {
  jobTtlSeconds: number;
  maxAttempts: number;
  maxConcurrency: number;
}

interface CreateScanJobArguments {
  descriptor: ScanCacheDescriptor;
  jobId: string;
  jobTokenHash: string;
  ttlSeconds: number;
}

type ExecuteCreateScanJob = (
  arguments_: CreateScanJobArguments
) => Promise<unknown>;
type ExecuteGetScanJob = (jobId: string, tokenHash: string) => Promise<unknown>;
type ExecuteClaimScanJob = (
  jobId: string,
  leaseSeconds: number,
  maxAttempts: number,
  maxConcurrency: number
) => Promise<unknown>;
type ExecuteCompleteScanJob = (
  jobId: string,
  cacheKey: string,
  fence: ScanJobFence
) => Promise<unknown>;
type ExecuteRecordScanJobFailure = (
  jobId: string,
  error: WebScanError,
  retryable: boolean,
  maxAttempts: number,
  fence: ScanJobFence
) => Promise<unknown>;
type ExecuteRecordScanJobDispatchFailure = (
  jobId: string,
  dispatchGeneration: number,
  error: WebScanError
) => Promise<unknown>;

const CreateScanJobRowsSchema = z
  .array(
    z.object({
      resolved_dispatch_owner: z.boolean(),
      resolved_generation: z.number().int().nonnegative(),
      resolved_job_id: z.string().uuid(),
      resolved_state: z.enum(JOB_STATES),
    })
  )
  .length(1);

const FencedUpdateRowsSchema = z
  .array(z.object({ applied: z.boolean() }))
  .length(1);

const RecordScanJobFailureRowsSchema = z
  .array(z.object({ resolved_state: z.enum(JOB_STATES).nullable() }))
  .length(1);

const GetScanJobRowsSchema = z
  .array(
    z.object({
      job_state: z.enum(JOB_STATES),
      payload: z.unknown().nullable(),
      terminal_error: z.unknown().nullable(),
    })
  )
  .max(1);

const ClaimScanJobRowsSchema = z
  .array(
    z.object({
      attempt_count: z.number().int().nonnegative(),
      claim_action: z.enum(CLAIM_ACTIONS),
      resolved_cache_key: z.string().regex(/^[a-f0-9]{64}$/),
      resolved_generation: z.number().int().nonnegative(),
    })
  )
  .max(1);

const executeCreateScanJob: ExecuteCreateScanJob = (arguments_) => {
  const database = getDatabase();
  return database.$client`
    select * from public.create_shadscan_scan_job(
      ${arguments_.jobId}::uuid,
      ${arguments_.jobTokenHash},
      ${arguments_.descriptor.cacheKey},
      ${arguments_.descriptor.repositoryHash},
      ${arguments_.descriptor.commitSha},
      ${arguments_.descriptor.projectPath},
      ${arguments_.descriptor.category},
      ${arguments_.ttlSeconds}
    )
  `;
};

const executeGetScanJob: ExecuteGetScanJob = (jobId, tokenHash) => {
  const database = getDatabase();
  return database.$client`
    select * from public.get_shadscan_scan_job(
      ${jobId}::uuid,
      ${tokenHash}
    )
  `;
};

const executeClaimScanJob: ExecuteClaimScanJob = (
  jobId,
  leaseSeconds,
  maxAttempts,
  maxConcurrency
) => {
  const database = getDatabase();
  return database.$client`
    select * from public.claim_shadscan_scan_job(
      ${jobId}::uuid,
      ${leaseSeconds},
      ${maxAttempts},
      ${maxConcurrency}
    )
  `;
};

const executeCompleteScanJob: ExecuteCompleteScanJob = (
  jobId,
  cacheKey,
  fence
) => {
  const database = getDatabase();
  return database.$client`
    select public.complete_shadscan_scan_job(
      ${jobId}::uuid,
      ${cacheKey},
      ${fence.attempts},
      ${fence.dispatchGeneration}
    ) as applied
  `;
};

const executeRecordScanJobFailure: ExecuteRecordScanJobFailure = (
  jobId,
  error,
  retryable,
  maxAttempts,
  fence
) => {
  const database = getDatabase();
  return database.$client`
    select public.record_shadscan_scan_job_failure(
      ${jobId}::uuid,
      ${JSON.stringify(error)}::jsonb,
      ${retryable},
      ${maxAttempts},
      ${fence.attempts},
      ${fence.dispatchGeneration}
    ) as resolved_state
  `;
};

const executeRecordScanJobDispatchFailure: ExecuteRecordScanJobDispatchFailure =
  (jobId, dispatchGeneration, error) => {
    const database = getDatabase();
    return database.$client`
      select public.record_shadscan_scan_job_dispatch_failure(
        ${jobId}::uuid,
        ${dispatchGeneration},
        ${JSON.stringify(error)}::jsonb
      ) as applied
    `;
  };

const hashScanJobToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

const createScanJob = async (
  identity: ScanCacheIdentity,
  ttlSeconds: number,
  execute: ExecuteCreateScanJob = executeCreateScanJob
): Promise<ScanJobCreation> => {
  const descriptor = createScanCacheDescriptor(identity);
  const proposedJobId = randomUUID();
  const jobToken = randomBytes(32).toString("hex");
  const rows = CreateScanJobRowsSchema.parse(
    await execute({
      descriptor,
      jobId: proposedJobId,
      jobTokenHash: hashScanJobToken(jobToken),
      ttlSeconds,
    })
  );
  const row = rows[0];
  if (!row) {
    throw new Error("The scan job was not created.");
  }

  return {
    descriptor,
    dispatchGeneration: row.resolved_generation,
    dispatchOwner: row.resolved_dispatch_owner,
    jobId: row.resolved_job_id,
    jobToken,
    state: row.resolved_state,
  };
};

const getScanJobStatus = async (
  jobId: string,
  jobToken: string,
  execute: ExecuteGetScanJob = executeGetScanJob
): Promise<WebScanJobPollResponse | undefined> => {
  const rows = GetScanJobRowsSchema.parse(
    await execute(jobId, hashScanJobToken(jobToken))
  );
  const row = rows[0];
  if (!row) {
    return;
  }

  if (row.job_state === "completed" && row.payload !== null) {
    const result = hydrateCachedScanResponse(row.payload);
    if (result) {
      return WebScanJobPollResponseSchema.parse({
        result,
        status: "complete",
      });
    }
  }

  if (row.job_state === "failed" || row.job_state === "completed") {
    const fallbackError = {
      code: "SCAN_JOB_EXPIRED",
      message: "This queued scan expired. Submit it again.",
      retryable: true,
    } as const;
    return WebScanJobPollResponseSchema.parse({
      error:
        row.terminal_error === null
          ? fallbackError
          : WebScanErrorSchema.parse(row.terminal_error),
      status: "failed",
    });
  }

  return WebScanJobPollResponseSchema.parse({
    pollAfterMs: JOB_POLL_AFTER_MS,
    status: row.job_state,
  });
};

const claimScanJob = async (
  jobId: string,
  limits: ScanJobLimits,
  execute: ExecuteClaimScanJob = executeClaimScanJob
): Promise<ScanJobClaim | undefined> => {
  const rows = ClaimScanJobRowsSchema.parse(
    await execute(
      jobId,
      JOB_LEASE_SECONDS,
      limits.maxAttempts,
      limits.maxConcurrency
    )
  );
  const row = rows[0];
  return row
    ? {
        action: row.claim_action,
        attempts: row.attempt_count,
        cacheKey: row.resolved_cache_key,
        dispatchGeneration: row.resolved_generation,
      }
    : undefined;
};

const toFence = ({
  attempts,
  dispatchGeneration,
}: ScanJobFence): ScanJobFence => ({ attempts, dispatchGeneration });

/**
 * Completes the job only while the caller still holds the claimed attempt.
 * Returns false when a newer claim or reset superseded this worker.
 */
const completeScanJob = async (
  jobId: string,
  cacheKey: string,
  fence: ScanJobFence,
  execute: ExecuteCompleteScanJob = executeCompleteScanJob
): Promise<boolean> => {
  const [row] = FencedUpdateRowsSchema.parse(
    await execute(jobId, cacheKey, toFence(fence))
  );
  return row?.applied === true;
};

/**
 * Records a worker failure only while the caller still holds the claimed
 * attempt. Returns false when a newer claim or reset superseded this worker.
 */
const recordScanJobFailure = async (
  jobId: string,
  errorInput: WebScanError,
  retryable: boolean,
  maxAttempts: number,
  fence: ScanJobFence,
  execute: ExecuteRecordScanJobFailure = executeRecordScanJobFailure
): Promise<boolean> => {
  const error = WebScanErrorSchema.parse(errorInput);
  const [row] = RecordScanJobFailureRowsSchema.parse(
    await execute(jobId, error, retryable, maxAttempts, toFence(fence))
  );
  return Boolean(row?.resolved_state);
};

/**
 * Fails a job whose queue publication failed, but only for the dispatch
 * generation this request created and only before any delivery was observed.
 */
const recordScanJobDispatchFailure = async (
  jobId: string,
  dispatchGeneration: number,
  errorInput: WebScanError,
  execute: ExecuteRecordScanJobDispatchFailure = executeRecordScanJobDispatchFailure
): Promise<boolean> => {
  const error = WebScanErrorSchema.parse(errorInput);
  const [row] = FencedUpdateRowsSchema.parse(
    await execute(jobId, dispatchGeneration, error)
  );
  return row?.applied === true;
};

const getScanJobIdempotencyKey = (
  job: Pick<ScanJobCreation, "dispatchGeneration" | "jobId">
): string => `${job.jobId}:${job.dispatchGeneration}`;

export type {
  CreateScanJobArguments,
  ExecuteClaimScanJob,
  ExecuteCompleteScanJob,
  ExecuteCreateScanJob,
  ExecuteGetScanJob,
  ExecuteRecordScanJobDispatchFailure,
  ExecuteRecordScanJobFailure,
  ScanJobClaim,
  ScanJobCreation,
  ScanJobFence,
  ScanJobLimits,
};
export {
  claimScanJob,
  completeScanJob,
  createScanJob,
  getScanJobIdempotencyKey,
  getScanJobStatus,
  hashScanJobToken,
  JOB_LEASE_SECONDS,
  JOB_POLL_AFTER_MS,
  recordScanJobDispatchFailure,
  recordScanJobFailure,
};
