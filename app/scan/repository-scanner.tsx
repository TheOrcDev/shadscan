"use client";

import {
  ArrowClockwiseIcon,
  GithubLogoIcon,
  MagnifyingGlassIcon,
  TerminalWindowIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import {
  type RefObject,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { CopyButton } from "@/components/copy-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { ClientWebScanJobPollResponseSchema } from "@/lib/shadscan-web/client-contracts";
import {
  parseRetryAfterMs,
  planNextQueuedScanPoll,
  QUEUED_SCAN_WAIT_EXCEEDED_ERROR,
} from "@/lib/shadscan-web/queued-scan-polling";
import {
  MAX_REPOSITORY_INPUT_LENGTH,
  type WebScanError,
  type WebScanErrorCode,
  type WebScanState,
} from "@/lib/shadscan-web/types";
import { scanGitHubRepository } from "./actions";
import { QueuedScanStatus } from "./queued-scan-status";
import { ScanLoading } from "./scan-loading";
import { ScanResult } from "./scan-result";

const INITIAL_SCAN_STATE = { status: "idle" } as const satisfies WebScanState;
const REPOSITORY_FORM_ID = "scan-repository-form";
const REPOSITORY_INPUT_ID = "github-repository";
const REPOSITORY_ERROR_ID = "github-repository-error";
const PROJECT_SELECT_ID = "github-project-path";
const CLI_FALLBACK_CODES = new Set<WebScanErrorCode>([
  "PRIVATE_REPOSITORY_UNSUPPORTED",
  "PROJECT_DISCOVERY_FAILED",
  "SCAN_TIMEOUT",
  "SCAN_WORKER_FAILED",
  "SOURCE_TOO_LARGE",
  "SOURCE_UNSUPPORTED",
]);

const isQueuedScanState = (
  state: WebScanState
): state is Extract<WebScanState, { status: "queued" | "running" }> =>
  state.status === "queued" || state.status === "running";

interface PolledScanState {
  jobKey: string;
  state: WebScanState;
}

interface QueuedScanPollProgress {
  attempt: number;
  jobKey: string;
  startedAt: number;
}

const getQueuedScanKey = (state: WebScanState): string | undefined =>
  isQueuedScanState(state) ? `${state.jobId}:${state.jobToken}` : undefined;

const useQueuedScan = (
  actionState: WebScanState,
  isPending: boolean
): WebScanState => {
  const [polledState, setPolledState] = useState<PolledScanState>();
  const pollProgressRef = useRef<QueuedScanPollProgress | undefined>(undefined);
  const actionJobKey = getQueuedScanKey(actionState);
  const state =
    polledState && polledState.jobKey === actionJobKey
      ? polledState.state
      : actionState;

  useEffect(() => {
    if (isPending || !isQueuedScanState(state)) {
      return;
    }

    const controller = new AbortController();
    const jobKey = `${state.jobId}:${state.jobToken}`;
    if (pollProgressRef.current?.jobKey !== jobKey) {
      pollProgressRef.current = { attempt: 0, jobKey, startedAt: Date.now() };
    }
    const progress = pollProgressRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const setNextState = (nextState: WebScanState): void => {
      setPolledState({ jobKey, state: nextState });
    };
    const setErrorState = (error: WebScanError): void => {
      setNextState({
        error,
        projectPath: state.projectPath,
        repositoryInput: state.repositoryInput,
        status: "error",
      });
    };
    const scheduleNextPoll = (retryAfterMs?: number): void => {
      if (controller.signal.aborted) {
        return;
      }
      const plan = planNextQueuedScanPoll({
        attempt: progress.attempt,
        elapsedMs: Date.now() - progress.startedAt,
        pollAfterMs: state.pollAfterMs,
        retryAfterMs,
      });
      if (plan.kind === "timeout") {
        setErrorState(QUEUED_SCAN_WAIT_EXCEEDED_ERROR);
        return;
      }
      progress.attempt += 1;
      timer = setTimeout(poll, plan.delayMs);
    };
    const poll = async (): Promise<void> => {
      try {
        const response = await fetch(
          `/api/scan-jobs/${encodeURIComponent(state.jobId)}`,
          {
            cache: "no-store",
            headers: { Authorization: `Bearer ${state.jobToken}` },
            signal: controller.signal,
          }
        );
        if (response.status === 404) {
          setErrorState({
            code: "SCAN_JOB_EXPIRED",
            message: "This queued scan expired. Submit it again.",
            retryable: true,
          });
          return;
        }
        if (!response.ok) {
          // Throttled and unavailable responses back off, honoring Retry-After.
          scheduleNextPoll(
            parseRetryAfterMs(response.headers.get("retry-after"))
          );
          return;
        }
        const status = ClientWebScanJobPollResponseSchema.parse(
          await response.json()
        );
        if (status.status === "queued" || status.status === "running") {
          setNextState({
            ...state,
            pollAfterMs: status.pollAfterMs,
            status: status.status,
          });
          return;
        }
        if (status.status === "complete") {
          setNextState({
            projectPath: state.projectPath,
            repository: state.repository,
            repositoryUrl: state.repositoryUrl,
            result: status.result,
            status: "complete",
          });
          return;
        }
        setErrorState(status.error);
      } catch {
        scheduleNextPoll();
      }
    };

    scheduleNextPoll();
    return () => {
      controller.abort();
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [isPending, state]);

  return state;
};

function CliFallback({
  localScanCommand,
  projectPath,
}: {
  localScanCommand: string;
  projectPath?: string;
}) {
  const command =
    projectPath && projectPath !== "."
      ? `${localScanCommand} ${projectPath}`
      : localScanCommand;

  return (
    <div className="mt-3 flex min-w-0 items-center gap-2 border-destructive/20 border-t pt-3">
      <TerminalWindowIcon aria-hidden="true" className="shrink-0" />
      <code className="min-w-0 flex-1 truncate text-foreground text-xs">
        {command}
      </code>
      <CopyButton
        aria-label="Copy local scan command"
        size="sm"
        text={command}
        variant="outline"
      >
        Copy command
      </CopyButton>
    </div>
  );
}

const getSubmitLabel = (isPending: boolean, state: WebScanState): string => {
  if (state.status === "queued") {
    return "Queued";
  }
  if (state.status === "running") {
    return "Scanning";
  }
  if (isPending) {
    return "Scanning";
  }
  return state.status === "project_selection_required"
    ? "Scan project"
    : "Scan";
};

function ProjectSelector({
  disabled,
  selectRef,
  state,
}: {
  disabled: boolean;
  selectRef: RefObject<HTMLSelectElement | null>;
  state: Extract<WebScanState, { status: "project_selection_required" }>;
}) {
  return (
    <Field className="mt-5">
      <FieldLabel htmlFor={PROJECT_SELECT_ID}>Project</FieldLabel>
      <select
        className="h-9 w-full border border-input bg-transparent px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
        defaultValue=""
        disabled={disabled}
        id={PROJECT_SELECT_ID}
        name="projectPath"
        ref={selectRef}
        required
      >
        <option disabled value="">
          Choose a project
        </option>
        {state.projects.map((project) => (
          <option key={project.path} value={project.path}>
            {project.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

function RepositoryForm({ localScanCommand }: { localScanCommand: string }) {
  const [actionState, formAction, isPending] = useActionState(
    scanGitHubRepository,
    INITIAL_SCAN_STATE
  );
  const state = useQueuedScan(actionState, isPending);
  const pending = isPending || isQueuedScanState(state);
  const [repositoryInput, setRepositoryInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const projectSelectRef = useRef<HTMLSelectElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);
  const inputError =
    state.status === "error" && state.error.code === "INVALID_REPOSITORY";
  const inputErrorMessage = state.status === "error" ? state.error.message : "";

  useEffect(() => {
    if (state.status === "complete") {
      resultHeadingRef.current?.focus();
      return;
    }

    if (state.status === "project_selection_required") {
      projectSelectRef.current?.focus();
      return;
    }

    if (inputError) {
      inputRef.current?.focus();
    }
  }, [inputError, state.status]);

  return (
    <div className="flex w-full flex-col gap-8">
      <form action={formAction} id={REPOSITORY_FORM_ID}>
        <Field data-disabled={pending} data-invalid={inputError}>
          <FieldLabel htmlFor={REPOSITORY_INPUT_ID}>
            GitHub repository
          </FieldLabel>
          <InputGroup data-disabled={pending}>
            <InputGroupInput
              aria-describedby={inputError ? REPOSITORY_ERROR_ID : undefined}
              aria-invalid={inputError}
              autoCapitalize="none"
              autoComplete="url"
              disabled={pending}
              id={REPOSITORY_INPUT_ID}
              maxLength={MAX_REPOSITORY_INPUT_LENGTH}
              name="repository"
              onChange={(event) => {
                setRepositoryInput(event.target.value);
              }}
              placeholder="owner/repository or https://github.com/owner/repository"
              ref={inputRef}
              required
              spellCheck={false}
              value={repositoryInput}
            />
            <InputGroupAddon align="inline-start">
              <GithubLogoIcon aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                disabled={pending}
                size="sm"
                type="submit"
                variant="default"
              >
                {pending ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <MagnifyingGlassIcon
                    aria-hidden="true"
                    data-icon="inline-start"
                  />
                )}
                {getSubmitLabel(isPending, state)}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
          {inputError ? (
            <FieldError id={REPOSITORY_ERROR_ID}>
              {inputErrorMessage}
            </FieldError>
          ) : null}
        </Field>

        {state.status === "project_selection_required" ? (
          <ProjectSelector
            disabled={pending}
            selectRef={projectSelectRef}
            state={state}
          />
        ) : null}

        {state.status === "error" && state.projectPath ? (
          <input name="projectPath" type="hidden" value={state.projectPath} />
        ) : null}
      </form>

      <p aria-live="polite" className="sr-only">
        {getLiveStatus(isPending, state)}
      </p>
      <ScanFeedback
        inputError={inputError}
        isPending={isPending}
        localScanCommand={localScanCommand}
        resultHeadingRef={resultHeadingRef}
        state={state}
      />
    </div>
  );
}

const getLiveStatus = (isPending: boolean, state: WebScanState): string => {
  if (isPending) {
    return "Scanning repository";
  }
  if (state.status === "complete") {
    return `Scan complete. Score ${state.result.report.score ?? "unassessed"}.`;
  }
  if (state.status === "queued") {
    return "Scan queued";
  }
  if (state.status === "running") {
    return "Scanning repository";
  }
  return state.status === "project_selection_required"
    ? "Choose a project to scan."
    : "";
};

function ScanFeedback({
  inputError,
  isPending,
  localScanCommand,
  resultHeadingRef,
  state,
}: {
  inputError: boolean;
  isPending: boolean;
  localScanCommand: string;
  resultHeadingRef: RefObject<HTMLHeadingElement | null>;
  state: WebScanState;
}) {
  if (isPending) {
    return <ScanLoading />;
  }
  if (state.status === "queued" || state.status === "running") {
    return <QueuedScanStatus status={state.status} />;
  }
  if (state.status === "idle") {
    return (
      <Empty className="min-h-80 border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MagnifyingGlassIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No scan yet</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  if (state.status === "error" && !inputError) {
    return (
      <Alert variant="destructive">
        <WarningCircleIcon aria-hidden="true" />
        <AlertTitle>Scan failed</AlertTitle>
        <AlertDescription>
          <p>{state.error.message}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {state.error.retryable ? (
              <Button
                form={REPOSITORY_FORM_ID}
                size="sm"
                type="submit"
                variant="outline"
              >
                <ArrowClockwiseIcon
                  aria-hidden="true"
                  data-icon="inline-start"
                />
                Retry
              </Button>
            ) : null}
          </div>
          {CLI_FALLBACK_CODES.has(state.error.code) ? (
            <CliFallback
              localScanCommand={localScanCommand}
              projectPath={state.projectPath}
            />
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }
  return state.status === "complete" ? (
    <ScanResult headingRef={resultHeadingRef} state={state} />
  ) : null;
}

function RepositoryScanner({ localScanCommand }: { localScanCommand: string }) {
  return <RepositoryForm localScanCommand={localScanCommand} />;
}

export { CliFallback, RepositoryScanner };
