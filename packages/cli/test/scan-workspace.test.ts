import { afterEach, describe, expect, it } from "vitest";
import { renderHumanReport } from "../src/render-human";
import { scanProject } from "../src/scan";
import { scanWorkspace } from "../src/scan-workspace";
import {
  cleanupWorkspaceFixtures,
  createWorkspaceFixture,
} from "./workspace-fixture";

const APP_ROW_PATTERN = /^ {2}apps\//;
const QUALIFIED_TITLE_PATTERN = /\((apps\/web|apps\/admin)\)$/;
const APP_EVIDENCE_PATH_PATTERN = /^apps\/(admin|web)\//;
const OVERSIZED_SOURCE_BYTES = 2 * 1024 * 1024 + 1;

const getProject = (
  report: Awaited<ReturnType<typeof scanWorkspace>>,
  packageDir: string
) =>
  report.workspace?.projects.find((entry) => entry.packageDir === packageDir);

afterEach(async () => {
  await cleanupWorkspaceFixtures();
});

describe("workspace scanning", () => {
  it("pools every application into one score and reports each package", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.schemaVersion).toBe(11);
    expect(report.workspace?.applicationCount).toBe(2);
    expect(report.score).not.toBeNull();
    expect(getProject(report, "apps/web")?.score).not.toBeNull();
    expect(getProject(report, "apps/admin")?.score).not.toBeNull();
  });

  it("reports a mixed adapter only when applications disagree", async () => {
    const mixedRoot = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });
    const sameRoot = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/docs", preset: "next" },
      ],
    });

    const mixed = await scanWorkspace(mixedRoot);
    const same = await scanWorkspace(sameRoot);

    expect(mixed.framework.adapter).toBe("mixed");
    expect(same.framework.adapter).toBe("next-app-router");
  });

  it("keeps library findings visible but out of the score", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "packages/ui", preset: "library" },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const libraryFindings = report.findings.filter(
      (finding) => finding.packageDir === "packages/ui"
    );

    expect(libraryFindings.length).toBeGreaterThan(0);
    expect(
      libraryFindings.every((finding) => finding.impactsScore === false)
    ).toBe(true);
    expect(getProject(report, "packages/ui")?.poolsIntoScore).toBe(false);
    expect(getProject(report, "packages/ui")?.score).not.toBeNull();
  });

  it("scores an app-at-root workspace identically to the app alone", async () => {
    const withLibrary = await createWorkspaceFixture({
      packages: [
        { path: ".", preset: "next" },
        { path: "packages/ui", preset: "library" },
        { path: "packages/icons", preset: "library" },
      ],
    });
    const appOnly = await createWorkspaceFixture({
      kind: "none",
      packages: [{ path: ".", preset: "next" }],
    });

    const pooled = await scanWorkspace(withLibrary);
    const alone = await scanWorkspace(appOnly);

    /**
     * Compare every category, not just the total. A library contributes both
     * weak categories (no document shell) and strong ones (its components are
     * accessible), which can cancel out in the total and hide a regression.
     */
    expect(pooled.categories).toEqual(alone.categories);
    expect(pooled.score).toBe(alone.score);
  });

  it("tags every finding with the package it came from", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const packageDirs = new Set(
      report.findings.map((finding) => finding.packageDir)
    );

    expect(packageDirs).toEqual(new Set(["apps/admin", "apps/web"]));
  });

  it("prefixes evidence paths so two packages stay distinguishable", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const paths = report.findings.flatMap((finding) =>
      finding.evidence.map((item) => item.filePath).filter(Boolean)
    );

    expect(paths.length).toBeGreaterThan(0);
    for (const filePath of paths) {
      expect(filePath).toMatch(APP_EVIDENCE_PATH_PATTERN);
    }
  });

  it("scans a lone application that lives below the root", async () => {
    /**
     * The shape of most real monorepos — one app under apps/, libraries
     * beside it, and a root package that declares no React. Counting
     * applications to pick the fast path sent this to the root and failed.
     */
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "packages/ui", preset: "library" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.score).not.toBeNull();
    expect(report.workspace?.applicationCount).toBe(1);
    expect(report.framework.adapter).toBe("next-app-router");
  });

  it("pools libraries when a workspace has no application at all", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "packages/ui", preset: "library" },
        { path: "packages/icons", preset: "library" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.workspace?.applicationCount).toBe(0);
    expect(report.score).not.toBeNull();
    expect(
      report.workspace?.projects.every((project) => project.poolsIntoScore)
    ).toBe(true);
  });

  it("records skipped packages without failing the run", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
        {
          files: { "src/index.ts": "export const noop = () => {};\n" },
          path: "packages/utils",
          preset: "none",
        },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.score).not.toBeNull();
    expect(
      report.workspace?.skipped.some(
        (skip) => skip.packageDir === "packages/utils"
      )
    ).toBe(true);
  });

  it("carries a package's partial coverage and warnings into the pooled report", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        {
          files: { "src/huge.tsx": "x".repeat(OVERSIZED_SOURCE_BYTES) },
          path: "apps/admin",
          preset: "vite",
        },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const complete = await scanWorkspace(
      await createWorkspaceFixture({
        packages: [{ path: "apps/web", preset: "next" }],
      })
    );

    expect(report.coverage.source).toBe("partial");
    expect(report.warnings).toContain(
      "apps/admin: Skipped 1 source file(s) larger than 2 MiB."
    );
    expect(
      report.warnings.some((warning) => warning.startsWith("apps/web: "))
    ).toBe(false);
    expect(complete.coverage.source).toBe("complete");
    expect(complete.warnings).toEqual([]);
  });

  it("labels warnings from a root package as (root)", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        {
          files: { "app/huge.tsx": "x".repeat(OVERSIZED_SOURCE_BYTES) },
          path: ".",
          preset: "next",
        },
        { path: "packages/ui", preset: "library" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.coverage.source).toBe("partial");
    expect(report.warnings).toContain(
      "(root): Skipped 1 source file(s) larger than 2 MiB."
    );
  });

  it("produces an identical report when run twice", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
        { path: "packages/ui", preset: "library" },
      ],
    });

    const first = await scanWorkspace(rootDir);
    const second = await scanWorkspace(rootDir);

    expect(JSON.stringify({ ...second, durationMs: 0 })).toBe(
      JSON.stringify({ ...first, durationMs: 0 })
    );
  });
});

describe("workspace human output", () => {
  const terminal = {
    color: false,
    columns: 120,
    unicode: true,
  } as const;

  it("shows applications, labels libraries, and lists skips", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
        { path: "packages/ui", preset: "library" },
        {
          files: { "src/index.ts": "export const noop = () => {};\n" },
          path: "packages/utils",
          preset: "none",
        },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const output = renderHumanReport(report, { includeRoast: false, terminal });

    expect(output).toContain("Workspace: pnpm");
    expect(output).toContain("2 applications pooled into this score");
    expect(output).toContain(
      "Libraries (reported, not counted toward the score)"
    );
    expect(output).toContain("packages/ui");
    expect(output).toContain("packages/utils");
    expect(output).toContain("across 2 applications in this workspace");
  });

  it("orders applications worst-first", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const output = renderHumanReport(report, { includeRoast: false, terminal });
    const scores = new Map(
      (report.workspace?.projects ?? []).map((project) => [
        project.packageDir,
        project.score ?? 0,
      ])
    );
    const [worst] = [...scores.entries()].sort(
      ([, left], [, right]) => left - right
    );
    const rows = output
      .split("\n")
      .filter((line) => APP_ROW_PATTERN.test(line));

    expect(rows[0]).toContain(worst?.[0]);
  });

  it("names the package on every work item so duplicates stay actionable", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);
    const titles = report.agentHandoff.workItems.map((item) => item.title);

    expect(titles.length).toBeGreaterThan(0);
    expect(titles.every((title) => QUALIFIED_TITLE_PATTERN.test(title))).toBe(
      true
    );
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("leaves single-package output unqualified", async () => {
    const rootDir = await createWorkspaceFixture({
      kind: "none",
      packages: [{ path: ".", preset: "next" }],
    });

    const report = await scanProject(rootDir);
    const output = renderHumanReport(report, { includeRoast: false, terminal });

    expect(report.workspace).toBeNull();
    expect(output).not.toContain("Workspace:");
    expect(
      report.agentHandoff.workItems.every((item) => !item.title.includes("("))
    ).toBe(true);
  });
});
