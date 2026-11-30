ALTER TABLE "scan_jobs" ADD COLUMN "dispatch_generation" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "scan_jobs" ADD COLUMN "dispatched_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "scan_jobs" ADD COLUMN "last_delivery_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "scan_jobs" SET "dispatched_at" = now() WHERE "dispatched_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "scan_jobs" ALTER COLUMN "dispatched_at" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "scan_jobs" ADD CONSTRAINT "scan_jobs_dispatch_generation_check" CHECK ("scan_jobs"."dispatch_generation" >= 0);
--> statement-breakpoint
DROP FUNCTION public."create_shadscan_scan_job"(uuid, text, text, text, text, text, text, integer);
--> statement-breakpoint
DROP FUNCTION public."claim_shadscan_scan_job"(uuid, integer, integer, integer);
--> statement-breakpoint
DROP FUNCTION public."complete_shadscan_scan_job"(uuid, text);
--> statement-breakpoint
DROP FUNCTION public."record_shadscan_scan_job_failure"(uuid, jsonb, boolean, integer);
--> statement-breakpoint
CREATE FUNCTION public."create_shadscan_scan_job"(
	"input_proposed_job_id" uuid,
	"input_token_hash" text,
	"input_cache_key" text,
	"input_repository_hash" text,
	"input_commit_sha" text,
	"input_project_path" text,
	"input_category" text,
	"input_ttl_seconds" integer
)
RETURNS TABLE (
	"resolved_job_id" uuid,
	"resolved_state" text,
	"resolved_generation" integer,
	"resolved_dispatch_owner" boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
	"existing_job" public.scan_jobs%ROWTYPE;
	"job_expires_at" timestamp with time zone;
	"now_at" timestamp with time zone := clock_timestamp();
	"should_reset" boolean;
	"stalled_before" timestamp with time zone;
BEGIN
	IF
		"input_proposed_job_id" IS NULL
		OR "input_token_hash" !~ '^[a-f0-9]{64}$'
		OR "input_cache_key" !~ '^[a-f0-9]{64}$'
		OR "input_repository_hash" !~ '^[a-f0-9]{64}$'
		OR "input_commit_sha" !~ '^[a-f0-9]{40}$'
		OR char_length("input_project_path") NOT BETWEEN 1 AND 512
		OR char_length("input_category") NOT BETWEEN 1 AND 64
		OR "input_ttl_seconds" NOT BETWEEN 60 AND 604800
	THEN
		RAISE EXCEPTION 'The scan-job entry is invalid.' USING ERRCODE = '22023';
	END IF;

	"job_expires_at" := "now_at" + make_interval(secs => "input_ttl_seconds");
	-- A queued job, or one whose worker lease lapsed, that no queue delivery
	-- has touched for this long has no live message and must be redispatched.
	"stalled_before" := "now_at" - interval '15 minutes';

	DELETE FROM public.scan_job_access AS expired_access
	WHERE expired_access.ctid IN (
		SELECT candidate.ctid
		FROM public.scan_job_access AS candidate
		WHERE candidate.expires_at <= "now_at"
		ORDER BY candidate.expires_at
		LIMIT 100
	);

	DELETE FROM public.scan_jobs AS expired_job
	WHERE expired_job.ctid IN (
		SELECT candidate.ctid
		FROM public.scan_jobs AS candidate
		WHERE candidate.expires_at <= "now_at"
		ORDER BY candidate.expires_at
		LIMIT 100
	);

	LOOP
		SELECT * INTO "existing_job"
		FROM public.scan_jobs AS candidate
		WHERE candidate.cache_key = "input_cache_key"
		FOR UPDATE;

		IF FOUND THEN
			"should_reset" :=
				"existing_job".expires_at <= "now_at"
				OR "existing_job".state = 'failed'
				OR (
					"existing_job".state = 'completed'
					AND NOT EXISTS (
						SELECT 1 FROM public.scan_cache AS cache
						WHERE cache.cache_key = "existing_job".cache_key
							AND cache.expires_at > "now_at"
					)
				)
				OR (
					(
						"existing_job".state = 'queued'
						OR (
							"existing_job".state = 'running'
							AND (
								"existing_job".lease_expires_at IS NULL
								OR "existing_job".lease_expires_at <= "now_at"
							)
						)
					)
					AND greatest(
						"existing_job".dispatched_at,
						"existing_job".last_delivery_at
					) <= "stalled_before"
				);

			IF "should_reset" THEN
				UPDATE public.scan_jobs AS job
				SET
					attempts = 0,
					dispatch_generation = job.dispatch_generation + 1,
					dispatched_at = "now_at",
					expires_at = "job_expires_at",
					last_delivery_at = NULL,
					lease_expires_at = NULL,
					result_cache_key = NULL,
					state = 'queued',
					terminal_error = NULL,
					updated_at = "now_at"
				WHERE job.job_id = "existing_job".job_id
				RETURNING job.job_id, job.state, job.dispatch_generation
				INTO "resolved_job_id", "resolved_state", "resolved_generation";
			ELSE
				UPDATE public.scan_jobs AS job
				SET
					expires_at = greatest(job.expires_at, "job_expires_at"),
					updated_at = "now_at"
				WHERE job.job_id = "existing_job".job_id
				RETURNING job.job_id, job.state, job.dispatch_generation
				INTO "resolved_job_id", "resolved_state", "resolved_generation";
			END IF;

			"resolved_dispatch_owner" := "should_reset";
			EXIT;
		END IF;

		INSERT INTO public.scan_jobs AS job (
			attempts,
			cache_key,
			category,
			commit_sha,
			created_at,
			dispatch_generation,
			dispatched_at,
			expires_at,
			job_id,
			project_path,
			repository_hash,
			state,
			updated_at
		)
		VALUES (
			0,
			"input_cache_key",
			"input_category",
			"input_commit_sha",
			"now_at",
			0,
			"now_at",
			"job_expires_at",
			"input_proposed_job_id",
			"input_project_path",
			"input_repository_hash",
			'queued',
			"now_at"
		)
		ON CONFLICT (cache_key) DO NOTHING
		RETURNING job.job_id, job.state, job.dispatch_generation
		INTO "resolved_job_id", "resolved_state", "resolved_generation";

		IF FOUND THEN
			"resolved_dispatch_owner" := true;
			EXIT;
		END IF;
	END LOOP;

	INSERT INTO public.scan_job_access (
		created_at,
		expires_at,
		job_id,
		token_hash
	)
	VALUES (
		"now_at",
		"job_expires_at",
		"resolved_job_id",
		"input_token_hash"
	)
	ON CONFLICT (token_hash)
	DO UPDATE SET
		expires_at = excluded.expires_at,
		job_id = excluded.job_id;

	RETURN NEXT;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public."get_shadscan_scan_job"(
	"input_job_id" uuid,
	"input_token_hash" text
)
RETURNS TABLE ("job_state" text, "payload" jsonb, "terminal_error" jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
	"now_at" timestamp with time zone := clock_timestamp();
	"stalled_before" timestamp with time zone := "now_at" - interval '15 minutes';
BEGIN
	IF "input_job_id" IS NULL OR "input_token_hash" !~ '^[a-f0-9]{64}$' THEN
		RAISE EXCEPTION 'The scan-job credential is invalid.' USING ERRCODE = '22023';
	END IF;

	RETURN QUERY
	SELECT
		CASE
			WHEN job.expires_at <= "now_at" THEN 'failed'
			WHEN cache.payload IS NOT NULL THEN 'completed'
			WHEN job.state = 'completed' THEN 'failed'
			WHEN (
				job.state = 'queued'
				OR (
					job.state = 'running'
					AND (
						job.lease_expires_at IS NULL
						OR job.lease_expires_at <= "now_at"
					)
				)
			) AND greatest(job.dispatched_at, job.last_delivery_at) <= "stalled_before"
				THEN 'failed'
			ELSE job.state
		END,
		cache.payload,
		CASE
			WHEN job.expires_at <= "now_at" OR (
				job.state = 'completed' AND cache.payload IS NULL
			) THEN jsonb_build_object(
				'code', 'SCAN_JOB_EXPIRED',
				'message', 'This queued scan expired. Submit it again.',
				'retryable', true
			)
			WHEN cache.payload IS NULL AND (
				job.state = 'queued'
				OR (
					job.state = 'running'
					AND (
						job.lease_expires_at IS NULL
						OR job.lease_expires_at <= "now_at"
					)
				)
			) AND greatest(job.dispatched_at, job.last_delivery_at) <= "stalled_before"
				THEN jsonb_build_object(
					'code', 'SCAN_TIMEOUT',
					'message', 'The queued scan stopped making progress. Submit it again.',
					'retryable', true
				)
			ELSE job.terminal_error
		END
	FROM public.scan_jobs AS job
	INNER JOIN public.scan_job_access AS access
		ON access.job_id = job.job_id
		AND access.token_hash = "input_token_hash"
	LEFT JOIN public.scan_cache AS cache
		ON cache.cache_key = job.cache_key
		AND cache.expires_at > "now_at"
	WHERE job.job_id = "input_job_id";
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION public."claim_shadscan_scan_job"(
	"input_job_id" uuid,
	"input_lease_seconds" integer,
	"input_max_attempts" integer,
	"input_max_concurrency" integer
)
RETURNS TABLE (
	"claim_action" text,
	"attempt_count" integer,
	"resolved_cache_key" text,
	"resolved_generation" integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
	"active_count" integer;
	"job" public.scan_jobs%ROWTYPE;
	"now_at" timestamp with time zone := clock_timestamp();
BEGIN
	IF
		"input_job_id" IS NULL
		OR "input_lease_seconds" NOT BETWEEN 30 AND 3600
		OR "input_max_attempts" NOT BETWEEN 1 AND 10
		OR "input_max_concurrency" NOT BETWEEN 1 AND 10
	THEN
		RAISE EXCEPTION 'The scan-job claim is invalid.' USING ERRCODE = '22023';
	END IF;

	PERFORM pg_advisory_xact_lock(hashtext('shadscan_scan_job_claim'));

	SELECT * INTO "job"
	FROM public.scan_jobs
	WHERE job_id = "input_job_id"
	FOR UPDATE;

	IF NOT FOUND THEN
		RETURN;
	END IF;

	-- Every delivery proves a live queue message exists for this job.
	UPDATE public.scan_jobs
	SET last_delivery_at = "now_at"
	WHERE job_id = "input_job_id";

	"resolved_cache_key" := "job".cache_key;
	"attempt_count" := "job".attempts;
	"resolved_generation" := "job".dispatch_generation;

	IF "job".expires_at <= "now_at" THEN
		UPDATE public.scan_jobs
		SET
			lease_expires_at = NULL,
			state = 'failed',
			terminal_error = jsonb_build_object(
				'code', 'SCAN_JOB_EXPIRED',
				'message', 'This queued scan expired. Submit it again.',
				'retryable', true
			),
			updated_at = "now_at"
		WHERE job_id = "input_job_id";
		"claim_action" := 'terminal';
		RETURN NEXT;
		RETURN;
	END IF;

	IF EXISTS (
		SELECT 1 FROM public.scan_cache AS cache
		WHERE cache.cache_key = "job".cache_key
			AND cache.expires_at > "now_at"
	) THEN
		UPDATE public.scan_jobs
		SET
			lease_expires_at = NULL,
			result_cache_key = "job".cache_key,
			state = 'completed',
			terminal_error = NULL,
			updated_at = "now_at"
		WHERE job_id = "input_job_id";
		"claim_action" := 'completed';
		RETURN NEXT;
		RETURN;
	END IF;

	IF "job".state = 'failed' THEN
		"claim_action" := 'terminal';
		RETURN NEXT;
		RETURN;
	END IF;

	IF "job".state = 'completed' THEN
		"claim_action" := 'terminal';
		RETURN NEXT;
		RETURN;
	END IF;

	IF
		"job".state = 'running'
		AND "job".lease_expires_at IS NOT NULL
		AND "job".lease_expires_at > "now_at"
	THEN
		"claim_action" := 'busy';
		RETURN NEXT;
		RETURN;
	END IF;

	IF "job".attempts >= "input_max_attempts" THEN
		UPDATE public.scan_jobs
		SET
			lease_expires_at = NULL,
			state = 'failed',
			terminal_error = jsonb_build_object(
				'code', 'SCAN_WORKER_FAILED',
				'message', 'The queued scan could not finish after several attempts.',
				'retryable', true
			),
			updated_at = "now_at"
		WHERE job_id = "input_job_id";
		"claim_action" := 'terminal';
		RETURN NEXT;
		RETURN;
	END IF;

	SELECT count(*)::integer INTO "active_count"
	FROM public.scan_jobs AS active_job
	WHERE active_job.state = 'running'
		AND active_job.lease_expires_at > "now_at"
		AND active_job.job_id <> "input_job_id";

	IF "active_count" >= "input_max_concurrency" THEN
		"claim_action" := 'busy';
		RETURN NEXT;
		RETURN;
	END IF;

	UPDATE public.scan_jobs
	SET
		attempts = attempts + 1,
		lease_expires_at = "now_at" + make_interval(secs => "input_lease_seconds"),
		state = 'running',
		terminal_error = NULL,
		updated_at = "now_at"
	WHERE job_id = "input_job_id"
	RETURNING attempts INTO "attempt_count";

	"claim_action" := 'claimed';
	RETURN NEXT;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION public."complete_shadscan_scan_job"(
	"input_job_id" uuid,
	"input_cache_key" text,
	"input_attempts" integer,
	"input_generation" integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
	"now_at" timestamp with time zone := clock_timestamp();
BEGIN
	IF
		"input_job_id" IS NULL
		OR "input_cache_key" !~ '^[a-f0-9]{64}$'
		OR "input_attempts" IS NULL
		OR "input_attempts" NOT BETWEEN 1 AND 10
		OR "input_generation" IS NULL
		OR "input_generation" < 0
	THEN
		RAISE EXCEPTION 'The scan-job completion is invalid.' USING ERRCODE = '22023';
	END IF;

	IF NOT EXISTS (
		SELECT 1
		FROM public.scan_jobs AS job
		INNER JOIN public.scan_cache AS cache
			ON cache.cache_key = job.cache_key
			AND cache.expires_at > "now_at"
		WHERE job.job_id = "input_job_id"
			AND job.cache_key = "input_cache_key"
	) THEN
		RAISE EXCEPTION 'The completed scan cache entry is unavailable.' USING ERRCODE = '23514';
	END IF;

	-- Only the worker holding the current claim may finish the job. Resets
	-- restart attempts at zero, so the generation is part of the fence.
	UPDATE public.scan_jobs AS job
	SET
		last_delivery_at = "now_at",
		lease_expires_at = NULL,
		result_cache_key = "input_cache_key",
		state = 'completed',
		terminal_error = NULL,
		updated_at = "now_at"
	WHERE job.job_id = "input_job_id"
		AND job.cache_key = "input_cache_key"
		AND job.dispatch_generation = "input_generation"
		AND job.attempts = "input_attempts"
		AND job.state = 'running';

	RETURN FOUND;
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION public."record_shadscan_scan_job_failure"(
	"input_job_id" uuid,
	"input_error" jsonb,
	"input_retryable" boolean,
	"input_max_attempts" integer,
	"input_attempts" integer,
	"input_generation" integer
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
	"now_at" timestamp with time zone := clock_timestamp();
	"resolved_state" text;
BEGIN
	IF
		"input_job_id" IS NULL
		OR jsonb_typeof("input_error") <> 'object'
		OR octet_length("input_error"::text) > 8192
		OR "input_retryable" IS NULL
		OR "input_max_attempts" NOT BETWEEN 1 AND 10
		OR "input_attempts" IS NULL
		OR "input_attempts" NOT BETWEEN 1 AND 10
		OR "input_generation" IS NULL
		OR "input_generation" < 0
	THEN
		RAISE EXCEPTION 'The scan-job failure is invalid.' USING ERRCODE = '22023';
	END IF;

	-- A stale worker whose claim was superseded must not rewrite the job.
	UPDATE public.scan_jobs AS job
	SET
		last_delivery_at = "now_at",
		lease_expires_at = NULL,
		state = CASE
			WHEN "input_retryable" AND job.attempts < "input_max_attempts" THEN 'queued'
			ELSE 'failed'
		END,
		terminal_error = CASE
			WHEN "input_retryable" AND job.attempts < "input_max_attempts" THEN NULL
			ELSE "input_error"
		END,
		updated_at = "now_at"
	WHERE job.job_id = "input_job_id"
		AND job.dispatch_generation = "input_generation"
		AND job.attempts = "input_attempts"
		AND job.state = 'running'
	RETURNING job.state INTO "resolved_state";

	RETURN "resolved_state";
END;
$function$;
--> statement-breakpoint
CREATE FUNCTION public."record_shadscan_scan_job_dispatch_failure"(
	"input_job_id" uuid,
	"input_generation" integer,
	"input_error" jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
	IF
		"input_job_id" IS NULL
		OR "input_generation" IS NULL
		OR "input_generation" < 0
		OR jsonb_typeof("input_error") <> 'object'
		OR octet_length("input_error"::text) > 8192
	THEN
		RAISE EXCEPTION 'The scan-job dispatch failure is invalid.' USING ERRCODE = '22023';
	END IF;

	-- Fail only the generation this request dispatched, and only while no
	-- queue delivery has proven that another request's message exists.
	UPDATE public.scan_jobs AS job
	SET
		lease_expires_at = NULL,
		state = 'failed',
		terminal_error = "input_error",
		updated_at = clock_timestamp()
	WHERE job.job_id = "input_job_id"
		AND job.dispatch_generation = "input_generation"
		AND job.state = 'queued'
		AND job.attempts = 0
		AND job.last_delivery_at IS NULL;

	RETURN FOUND;
END;
$function$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."create_shadscan_scan_job"(uuid, text, text, text, text, text, text, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."get_shadscan_scan_job"(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."claim_shadscan_scan_job"(uuid, integer, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."complete_shadscan_scan_job"(uuid, text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."record_shadscan_scan_job_failure"(uuid, jsonb, boolean, integer, integer, integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public."record_shadscan_scan_job_dispatch_failure"(uuid, integer, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."create_shadscan_scan_job"(uuid, text, text, text, text, text, text, integer) TO "shadscan_runtime";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."get_shadscan_scan_job"(uuid, text) TO "shadscan_runtime";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."claim_shadscan_scan_job"(uuid, integer, integer, integer) TO "shadscan_runtime";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."complete_shadscan_scan_job"(uuid, text, integer, integer) TO "shadscan_runtime";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."record_shadscan_scan_job_failure"(uuid, jsonb, boolean, integer, integer, integer) TO "shadscan_runtime";
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public."record_shadscan_scan_job_dispatch_failure"(uuid, integer, jsonb) TO "shadscan_runtime";
