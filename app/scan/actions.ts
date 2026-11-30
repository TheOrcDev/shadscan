"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { PortableSubdirectorySchema } from "@/lib/shadscan-api/contracts";
import { getClientAddress } from "@/lib/shadscan-web/client-address";
import { WebScanErrorStateSchema } from "@/lib/shadscan-web/contracts";
import { toWebScanFailure } from "@/lib/shadscan-web/errors";
import { writeWebScanLog } from "@/lib/shadscan-web/log";
import { executeWebRepositoryScan } from "@/lib/shadscan-web/run-repository-scan";
import {
  MAX_REPOSITORY_INPUT_LENGTH,
  type WebScanState,
} from "@/lib/shadscan-web/types";

const MAX_PROJECT_PATH_LENGTH = 512;

const getBoundedRepositoryInput = (value: FormDataEntryValue | null): string =>
  typeof value === "string" ? value.slice(0, MAX_REPOSITORY_INPUT_LENGTH) : "";

const scanGitHubRepository = async (
  _previousState: WebScanState,
  formData: FormData
): Promise<WebScanState> => {
  const startedAt = Date.now();
  const requestId = randomUUID();
  const repositoryValue = formData.get("repository");
  const projectPathValue = formData.get("projectPath");
  const repositoryInput = getBoundedRepositoryInput(repositoryValue);
  const projectPathResult = PortableSubdirectorySchema.safeParse(
    typeof projectPathValue === "string"
      ? projectPathValue.slice(0, MAX_PROJECT_PATH_LENGTH)
      : undefined
  );

  try {
    const requestHeaders = await headers();
    const result = await executeWebRepositoryScan({
      clientAddress: getClientAddress(requestHeaders),
      projectPath:
        typeof projectPathValue === "string" && projectPathValue.length > 0
          ? projectPathValue
          : undefined,
      repositoryInput: repositoryValue,
    });
    if (result.status === "project_selection_required") {
      writeWebScanLog({
        durationMs: Date.now() - startedAt,
        event: "web_scan",
        outcome: "selection_required",
        repository: result.repository,
        requestId,
      });
      return result;
    }
    if (result.status === "queued") {
      writeWebScanLog({
        durationMs: Date.now() - startedAt,
        event: "web_scan",
        outcome: "queued",
        repository: result.repository,
        requestId,
      });
      return result;
    }
    const { report, scan } = result.result;
    writeWebScanLog({
      actionableCount: report.agentHandoff.workItems.length,
      durationMs: Date.now() - startedAt,
      engineVersion: scan.engineVersion,
      event: "web_scan",
      outcome: "completed",
      repository: result.repository,
      requestId,
      resolvedRevision: scan.resolvedRevision,
      rulesetVersion: scan.rulesetVersion,
      score: report.score,
    });
    return result;
  } catch (error) {
    const { diagnostics, publicError } = toWebScanFailure(error);
    writeWebScanLog({
      durationMs: Date.now() - startedAt,
      errorCode: publicError.code,
      event: "web_scan",
      failureKind: diagnostics.kind,
      failureStage: diagnostics.stage,
      internalErrorCode: diagnostics.internalErrorCode,
      internalStatus: diagnostics.internalStatus,
      limitBytes: diagnostics.limitBytes,
      observedBytes: diagnostics.observedBytes,
      outcome: "failed",
      requestId,
      upstreamRequestId: diagnostics.upstreamRequestId,
      upstreamStatus: diagnostics.upstreamStatus,
    });
    return WebScanErrorStateSchema.parse({
      error: publicError,
      projectPath: projectPathResult.success
        ? projectPathResult.data
        : undefined,
      repositoryInput,
      status: "error",
    });
  }
};

export { scanGitHubRepository };
