import {
  type AuditFinding,
  type AuditReport,
  createAuditReport,
  type WorkspaceReport,
  type WorkspaceReportProject,
} from "./audit";
import { type ProjectDiscovery, ProjectDiscoveryError } from "./discovery";
import {
  BUNDLED_RULESET_VERSION,
  type ScanOptions,
  scanDiscoveredProject,
} from "./scan";
import { discoverWorkspacePackages, type WorkspaceProject } from "./workspace";

interface ScannedProject {
  project: WorkspaceProject;
  report: AuditReport;
}

type PooledAdapter = ProjectDiscovery["framework"]["adapter"] | "mixed";

/**
 * Evidence arrives project-relative, so two packages would otherwise both
 * report `src/App.tsx`. Re-prefixing with the package directory keeps pooled
 * evidence navigable from the workspace root.
 */
const prefixFindings = (
  findings: AuditFinding[],
  packageDir: string,
  poolsIntoScore: boolean
): AuditFinding[] =>
  findings.map((finding) => ({
    ...finding,
    evidence: finding.evidence.map((item) =>
      item.filePath
        ? {
            ...item,
            filePath:
              packageDir === "."
                ? item.filePath
                : `${packageDir}/${item.filePath}`,
          }
        : item
    ),
    /**
     * Library findings stay visible but must not move the score. The existing
     * category maths already filters on this flag, so excluding them needs no
     * second scoring path.
     */
    impactsScore: poolsIntoScore && finding.impactsScore,
    packageDir,
  }));

/**
 * A pooled report describes several packages, so an adapter that only
 * describes one would be a lie. `mixed` is reported when applications
 * disagree; the per-package adapters stay in `workspace.projects[]`.
 */
const getPooledAdapter = (applications: ScannedProject[]): PooledAdapter => {
  const adapters = new Set(
    applications.map((entry) => entry.report.framework.adapter)
  );
  const [only] = [...adapters];

  return adapters.size === 1 && only ? only : "mixed";
};

const toWorkspaceReportProject = (
  { project, report }: ScannedProject,
  poolsIntoScore: boolean
): WorkspaceReportProject => ({
  adapter: report.framework.adapter,
  grade: report.grade,
  kind: project.kind,
  kindReason: project.kindReason,
  packageDir: project.packageDir,
  packageName: report.packageName,
  poolsIntoScore,
  score: report.score,
});

/**
 * Source budgets and unsafe-path skips are recorded per package while its
 * rules run, so the pooled report must carry them forward: a workspace in
 * which any package was only partly read is itself only partly covered.
 * Warnings are prefixed with their package so duplicates stay attributable.
 */
const aggregateCoverage = (
  scanned: ScannedProject[]
): Pick<ProjectDiscovery, "sourceCoverage" | "warnings"> => ({
  sourceCoverage: scanned.some(
    (entry) => entry.report.coverage.source === "partial"
  )
    ? "partial"
    : "complete",
  warnings: scanned.flatMap(({ project, report }) =>
    report.warnings.map(
      (warning) =>
        `${project.packageDir === "." ? "(root)" : project.packageDir}: ${warning}`
    )
  ),
});

/**
 * The representative is the first application, but UI SDK may live in any
 * package, so the pooled report carries the representative's UI SDK when it
 * has one and otherwise the first scanned package's, in workspace order.
 */
const getWorkspaceUiSdk = (
  representative: ProjectDiscovery,
  scanned: ScannedProject[]
): ProjectDiscovery["uiSdk"] =>
  representative.uiSdk ??
  scanned.find((entry) => entry.report.uiSdk)?.report.uiSdk ??
  null;

/**
 * The pooled report needs a project for the fields describing the run as a
 * whole. It carries the workspace root so evidence paths — already
 * workspace-relative by this point — survive normalization unchanged.
 */
const createWorkspaceRootProject = (
  rootDir: string,
  representative: ProjectDiscovery,
  adapter: PooledAdapter,
  scanned: ScannedProject[]
): ProjectDiscovery => ({
  ...representative,
  ...aggregateCoverage(scanned),
  framework: {
    ...representative.framework,
    adapter: adapter as ProjectDiscovery["framework"]["adapter"],
  },
  packageName: null,
  rootDir,
  selectedProjectPath: ".",
  uiSdk: getWorkspaceUiSdk(representative, scanned),
});

/**
 * Prefer an application for the fields describing the run; a library-only
 * workspace still deserves a report rather than an error. The discovery is
 * reused rather than repeated, and snapshotted before any rule runs against
 * it, because rules record coverage and warnings on the discovery they audit.
 */
const getRepresentative = (
  projects: WorkspaceProject[],
  discoveries: Map<string, ProjectDiscovery>
): ProjectDiscovery | null => {
  const project =
    projects.find((entry) => entry.kind === "application") ?? projects[0];
  const discovery = project ? discoveries.get(project.packageDir) : undefined;

  return discovery ? structuredClone(discovery) : null;
};

/**
 * Audits every application in a workspace and pools their findings into one
 * score. Libraries are scanned and reported but excluded from the pool: a
 * React library scores zero on document-shell rules it should never satisfy.
 */
const scanWorkspace = async (
  rootDir: string,
  options: ScanOptions = {}
): Promise<AuditReport> => {
  const startedAt = performance.now();
  const { discoveries, workspace } = await discoverWorkspacePackages(
    rootDir,
    options.filesystemRoot
  );
  const filesystemRoot = options.filesystemRoot ?? workspace.rootDir;
  const representative = getRepresentative(workspace.projects, discoveries);
  const scanned: ScannedProject[] = [];

  for (const project of workspace.projects) {
    options.signal?.throwIfAborted();
    const discovery = discoveries.get(project.packageDir);
    if (!discovery) {
      continue;
    }

    scanned.push({
      project,
      report: await scanDiscoveredProject(discovery, {
        ...options,
        filesystemRoot,
      }),
    });
  }

  if (scanned.length === 0 || !representative) {
    throw new ProjectDiscoveryError(
      "No auditable React package was found in this workspace; run shadscan from a React application package.",
      "UNSUPPORTED_PROJECT"
    );
  }

  const applications = scanned.filter(
    (entry) => entry.project.kind === "application"
  );
  /**
   * With no application present there is nothing for a library to drag down,
   * so a library-only workspace pools its libraries rather than reporting an
   * unassessed score.
   */
  const poolsIntoScore = (entry: ScannedProject): boolean =>
    applications.length === 0 || entry.project.kind === "application";
  const pooledFindings = scanned.flatMap((entry) =>
    prefixFindings(
      entry.report.findings,
      entry.project.packageDir,
      poolsIntoScore(entry)
    )
  );

  const workspaceReport: WorkspaceReport = {
    applicationCount: applications.length,
    kind: workspace.kind,
    projects: scanned.map((entry) =>
      toWorkspaceReportProject(entry, poolsIntoScore(entry))
    ),
    skipped: workspace.skipped,
    truncated: workspace.truncated,
  };

  return createAuditReport({
    category: options.category,
    durationMs: performance.now() - startedAt,
    findings: pooledFindings,
    project: createWorkspaceRootProject(
      workspace.rootDir,
      representative,
      getPooledAdapter(applications),
      scanned
    ),
    rulesetVersion: BUNDLED_RULESET_VERSION,
    source: options.source,
    workspace: workspaceReport,
  });
};

export { scanWorkspace };
