import path from "node:path";
import type { AuditFinding, AuditReport } from "../../src/audit";
import { createAuditReport, ENGINE_VERSION } from "../../src/audit";
import type { ProjectDiscovery } from "../../src/discovery";

// The AuditReport behind the agent handoff. render-agent-prompt.test.ts uses
// it for behavior tests, and copybook/definitions/cli-handoff.ts renders it
// into the shadscan.cli.handoff snapshots. This file is test-only: it is not
// in the package's `files` and no src/ module imports it.

const PROJECT_ROOT = path.join("/tmp", "shadscan-prompt-project");

/**
 * The engine version the Copybook snapshots show. The real ENGINE_VERSION
 * changes every release; pinning it keeps a release from rewriting the
 * snapshots.
 */
const FIXTURE_ENGINE_VERSION = "0.0.0-fixture";

const createProject = (
  overrides: Partial<ProjectDiscovery> = {}
): ProjectDiscovery => ({
  dependencies: { react: "19.2.4" },
  framework: {
    adapter: "generic-react",
    evidence: ["react dependency found"],
  },
  packageManager: "pnpm",
  packageManagerRoot: PROJECT_ROOT,
  packageName: "prompt-fixture",
  paths: {
    appDir: null,
    astroPagesDir: null,
    bladeRootView: null,
    inertiaPagesDir: null,
    packageJson: path.join(PROJECT_ROOT, "package.json"),
    pagesDir: null,
    reactRouterAppDir: null,
    reactRouterRoot: null,
    routesDir: null,
    srcDir: path.join(PROJECT_ROOT, "src"),
    tailwindCss: null,
    tsconfig: null,
    viteEntry: null,
  },
  rootDir: PROJECT_ROOT,
  selectedProjectPath: ".",
  scripts: {
    build: "vite build",
    check: "ultracite check",
  },
  shadcn: {
    aliases: {},
    confidence: "high",
    configPath: path.join(PROJECT_ROOT, "components.json"),
    style: "default",
  },
  sourceCoverage: "complete",
  versions: {
    astro: null,
    inertia: null,
    laravel: null,
    next: null,
    react: "19.2.4",
    reactRouter: null,
    tanstackStart: null,
    vite: null,
  },
  warnings: [],
  ...overrides,
});

const createFinding = (
  overrides: Partial<AuditFinding> = {}
): AuditFinding => ({
  category: "accessibility",
  confidence: "high",
  description: "Checks whether buttons have accessible names.",
  evidence: [
    {
      filePath: path.join(PROJECT_ROOT, "src", "Button.tsx"),
      line: 8,
      message: "An unnamed button was found.",
    },
  ],
  id: "button-has-name",
  impactsScore: true,
  packageDir: null,
  maxScore: 4,
  remediation: "Give the button an accessible name.",
  roast: "This must not enter the prompt.",
  score: 0,
  severity: "error",
  status: "fail",
  title: "button has an accessible name",
  ...overrides,
});

/** The same rule as createFinding, passing: the report has no work items. */
const createPassingFinding = (): AuditFinding =>
  createFinding({
    evidence: [{ message: "All buttons have accessible names." }],
    remediation: null,
    roast: null,
    score: 4,
    status: "pass",
  });

const createPromptReport = (
  findings: AuditFinding[] = [createFinding()],
  project: ProjectDiscovery = createProject()
): AuditReport =>
  createAuditReport({
    durationMs: 17,
    findings,
    project,
    rulesetVersion: "2026.07.0",
    source: {
      digest: "sha256:abc123",
      kind: "snapshot",
      revision: null,
    },
  });

/**
 * Replaces the release-specific engine version in a report: `engineVersion`
 * and the `@shadscan/cli@<version>` in `verification.shadscanCommand`. Throws
 * when the report or the command does not carry ENGINE_VERSION, so a change
 * to how the CLI builds either fails here instead of leaving a
 * release-dependent snapshot.
 */
const pinEngineVersion = (
  report: AuditReport,
  version: string = FIXTURE_ENGINE_VERSION
): AuditReport => {
  if (report.engineVersion !== ENGINE_VERSION) {
    throw new Error(
      `Expected a report from engine ${ENGINE_VERSION}, got ${report.engineVersion}.`
    );
  }
  const { verification } = report.agentHandoff;
  const releaseSpecifier = `@shadscan/cli@${ENGINE_VERSION}`;
  if (!verification.shadscanCommand.includes(releaseSpecifier)) {
    throw new Error(
      `verification.shadscanCommand does not pin ${releaseSpecifier}: ${verification.shadscanCommand}`
    );
  }

  return {
    ...report,
    agentHandoff: {
      ...report.agentHandoff,
      verification: {
        ...verification,
        shadscanCommand: verification.shadscanCommand.replace(
          releaseSpecifier,
          `@shadscan/cli@${version}`
        ),
      },
    },
    engineVersion: version,
  };
};

export {
  createFinding,
  createPassingFinding,
  createProject,
  createPromptReport,
  FIXTURE_ENGINE_VERSION,
  PROJECT_ROOT,
  pinEngineVersion,
};
