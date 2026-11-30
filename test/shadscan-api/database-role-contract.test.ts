import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const REPOSITORY_COLUMN_PATTERN = /repository(?:_name)?\s+text/i;
const SOURCE_COLUMN_PATTERN = /source_(?:archive|contents?)\s+/i;

describe("database role contract", () => {
  it("never falls back to the runtime credential for migrations", async () => {
    const drizzleConfig = await readFile("drizzle.config.ts", "utf8");

    expect(drizzleConfig).toContain("process.env.DATABASE_MIGRATION_URL");
    expect(drizzleConfig).not.toContain("process.env.DATABASE_URL");
  });

  it("limits the runtime role to the hardened rate-limit function", async () => {
    const migration = await readFile("drizzle/0003_runtime_role.sql", "utf8");

    expect(migration).toContain('CREATE ROLE "shadscan_runtime"');
    expect(migration).toContain("NOLOGIN");
    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain(
      "SET search_path = pg_catalog, public, pg_temp"
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."consume_shadscan_rate_limits"(jsonb) TO "shadscan_runtime"'
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM "shadscan_runtime"'
    );
  });

  it("exposes scan caching only through hardened functions", async () => {
    const migration = await readFile("drizzle/0004_scan_cache.sql", "utf8");

    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain(
      "SET search_path = pg_catalog, public, pg_temp"
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON TABLE public.scan_cache FROM "shadscan_runtime"'
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."get_shadscan_scan_cache"(text) TO "shadscan_runtime"'
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."put_shadscan_scan_cache"(text, text, text, text, text, text, text, jsonb, integer) TO "shadscan_runtime"'
    );
  });

  it("exposes queued jobs only through lease and bearer-token functions", async () => {
    const migration = await readFile("drizzle/0005_scan_jobs.sql", "utf8");

    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain(
      "SET search_path = pg_catalog, public, pg_temp"
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON TABLE public.scan_jobs FROM "shadscan_runtime"'
    );
    expect(migration).toContain(
      'REVOKE ALL PRIVILEGES ON TABLE public.scan_job_access FROM "shadscan_runtime"'
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."create_shadscan_scan_job"(uuid, text, text, text, text, text, text, integer) TO "shadscan_runtime"'
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."claim_shadscan_scan_job"(uuid, integer, integer, integer) TO "shadscan_runtime"'
    );
    expect(migration).toContain(
      'GRANT EXECUTE ON FUNCTION public."get_shadscan_scan_job"(uuid, text) TO "shadscan_runtime"'
    );
    expect(migration).not.toMatch(REPOSITORY_COLUMN_PATTERN);
    expect(migration).not.toMatch(SOURCE_COLUMN_PATTERN);
  });

  it("fences queued-job transitions by claim and dispatch generation", async () => {
    const migration = await readFile(
      "drizzle/0006_scan_job_fencing.sql",
      "utf8"
    );
    const journal = JSON.parse(
      await readFile("drizzle/meta/_journal.json", "utf8")
    ) as { entries: { tag: string }[] };

    expect(journal.entries.map((entry) => entry.tag)).toContain(
      "0006_scan_job_fencing"
    );
    expect(migration).toContain("SECURITY DEFINER");
    expect(migration).toContain(
      "SET search_path = pg_catalog, public, pg_temp"
    );
    expect(migration).not.toContain("SECURITY INVOKER");
    expect(migration).not.toMatch(REPOSITORY_COLUMN_PATTERN);
    expect(migration).not.toMatch(SOURCE_COLUMN_PATTERN);

    // Superseded overloads must not stay executable without a fence.
    expect(migration).toContain(
      'DROP FUNCTION public."claim_shadscan_scan_job"(uuid, integer, integer, integer);'
    );
    expect(migration).toContain(
      'DROP FUNCTION public."complete_shadscan_scan_job"(uuid, text);'
    );
    expect(migration).toContain(
      'DROP FUNCTION public."record_shadscan_scan_job_failure"(uuid, jsonb, boolean, integer);'
    );

    for (const signature of [
      'public."create_shadscan_scan_job"(uuid, text, text, text, text, text, text, integer)',
      'public."get_shadscan_scan_job"(uuid, text)',
      'public."claim_shadscan_scan_job"(uuid, integer, integer, integer)',
      'public."complete_shadscan_scan_job"(uuid, text, integer, integer)',
      'public."record_shadscan_scan_job_failure"(uuid, jsonb, boolean, integer, integer, integer)',
      'public."record_shadscan_scan_job_dispatch_failure"(uuid, integer, jsonb)',
    ]) {
      expect(migration).toContain(
        `REVOKE EXECUTE ON FUNCTION ${signature} FROM PUBLIC`
      );
      expect(migration).toContain(
        `GRANT EXECUTE ON FUNCTION ${signature} TO "shadscan_runtime"`
      );
    }

    // Completion and failure are fenced by (generation, attempts, running):
    // a reset restarts attempts at zero, so attempts alone would be ABA-prone.
    const fencedClaimCount = migration.split(
      `AND job.dispatch_generation = "input_generation"\n\t\tAND job.attempts = "input_attempts"\n\t\tAND job.state = 'running'`
    ).length;
    expect(fencedClaimCount - 1).toBe(2);
    expect(migration).toContain(
      '"resolved_generation" := "job".dispatch_generation;'
    );
    // Rows waiting at migration time are not reported stalled immediately.
    expect(migration).toContain(
      'UPDATE "scan_jobs" SET "dispatched_at" = now()'
    );
    expect(migration).toContain(
      "dispatch_generation = job.dispatch_generation + 1"
    );
  });
});
