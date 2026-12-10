import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUDIT_REPORT_SCHEMA_VERSION,
  type AuditReport,
  AuditReportSchema,
  runAudit,
} from "../src/audit";
import { discoverProject } from "../src/discovery";
import { defaultRules } from "../src/rules/default-rules";
import { scanProject } from "../src/scan";
import { scanWorkspace } from "../src/scan-workspace";
import {
  createRuleFixture,
  createUiSdkFixture,
  DEFAULT_UI_SDK_VERSION,
  type RuleFixture,
} from "./rule-fixture";
import {
  cleanupWorkspaceFixtures,
  createWorkspaceFixture,
} from "./workspace-fixture";

const MISSING_COMPONENTS_JSON_WARNING =
  "components.json was not found; shadcn detection confidence is low.";
const UNPARSEABLE_COMPONENTS_JSON_WARNING =
  "components.json exists but could not be parsed.";
const UI_SDK_NOT_SHADCN_MESSAGE = "This project uses UI SDK, not shadcn.";
const COMPONENTS_JSON = `${JSON.stringify(
  { aliases: { components: "@/components", ui: "@/components/ui" } },
  null,
  2
)}\n`;
const APP_SOURCE = `export function App() {
  return (
    <main>
      <h1>App</h1>
      <button type="button">Save</button>
    </main>
  );
}
`;

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <title>Agent</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

/**
 * The top-level keys of a schema 9 report plus the schema 11 `agentReady`
 * headline, which non-UI SDK reports keep.
 */
const NON_UI_SDK_REPORT_KEYS = [
  "agentHandoff",
  "agentReady",
  "categories",
  "coverage",
  "durationMs",
  "engineVersion",
  "findings",
  "framework",
  "grade",
  "maxScore",
  "packageManager",
  "packageName",
  "rulesetVersion",
  "schemaVersion",
  "score",
  "scope",
  "shadcn",
  "source",
  "versions",
  "warnings",
  "workspace",
];

const fixtures: RuleFixture[] = [];
const tempDirs: string[] = [];

const track = (fixture: RuleFixture): RuleFixture => {
  fixtures.push(fixture);
  return fixture;
};

const createTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(tmpdir(), "shadscan-ui-sdk-detect-"));
  tempDirs.push(dir);
  return dir;
};

const writeFixtureFile = async (
  rootDir: string,
  filePath: string,
  content: string
): Promise<void> => {
  const absolutePath = path.join(rootDir, filePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content);
};

const getFinding = (report: AuditReport, id: string) =>
  report.findings.find((finding) => finding.id === id);

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true }))
  );
  await cleanupWorkspaceFixtures();
});

describe("UI SDK detection", () => {
  it("detects an app that declares both UI SDK packages", async () => {
    const fixture = track(await createUiSdkFixture());

    const project = await discoverProject(fixture.rootDir);

    expect(project.uiSdk).toEqual({
      coreVersion: DEFAULT_UI_SDK_VERSION,
      reactVersion: DEFAULT_UI_SDK_VERSION,
      supported: true,
    });
    expect(project.versions.react).toBe("19.2.4");
  });

  it("detects @ui-sdk/react alone, including as a devDependency", async () => {
    const fixture = track(await createRuleFixture());
    await fixture.write(
      "package.json",
      `${JSON.stringify({
        dependencies: { react: "19.2.4" },
        devDependencies: { "@ui-sdk/react": "^0.1.0-beta.24" },
      })}\n`
    );

    const project = await discoverProject(fixture.rootDir);

    expect(project.uiSdk).toEqual({
      coreVersion: null,
      reactVersion: "^0.1.0-beta.24",
      supported: true,
    });
  });

  it("detects @ui-sdk/core alone but does not mark it supported", async () => {
    const fixture = track(
      await createRuleFixture({
        "@ui-sdk/core": "0.1.0-beta.24",
        react: "19.2.4",
      })
    );

    const project = await discoverProject(fixture.rootDir);

    expect(project.uiSdk).toEqual({
      coreVersion: "0.1.0-beta.24",
      reactVersion: null,
      supported: false,
    });
  });

  it("reports no UI SDK when neither package is declared", async () => {
    const fixture = track(await createRuleFixture());

    const project = await discoverProject(fixture.rootDir);

    expect(project.uiSdk).toBeNull();
    expect(project.warnings).toEqual([MISSING_COMPONENTS_JSON_WARNING]);
  });

  it("reports mismatched UI SDK versions as declared", async () => {
    const fixture = track(
      await createRuleFixture({
        "@ui-sdk/core": "0.1.0-beta.20",
        "@ui-sdk/react": "0.1.0-beta.24",
        react: "19.2.4",
      })
    );

    const project = await discoverProject(fixture.rootDir);

    expect(project.uiSdk).toEqual({
      coreVersion: "0.1.0-beta.20",
      reactVersion: "0.1.0-beta.24",
      supported: true,
    });
  });

  it("falls back to UI SDK hoisted into the workspace root package.json", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        {
          files: { "src/App.tsx": APP_SOURCE },
          packageJson: { dependencies: { react: "19.2.4" } },
          path: "apps/web",
          preset: "none",
        },
        {
          files: { "src/App.tsx": APP_SOURCE },
          packageJson: {
            dependencies: {
              "@ui-sdk/react": "0.1.0-beta.25",
              react: "19.2.4",
            },
          },
          path: "apps/admin",
          preset: "none",
        },
      ],
      rootPackageJson: {
        devDependencies: {
          "@ui-sdk/core": "0.1.0-beta.24",
          "@ui-sdk/react": "0.1.0-beta.24",
        },
        packageManager: "pnpm@11.15.1",
      },
    });

    const web = await discoverProject(path.join(rootDir, "apps/web"));
    const admin = await discoverProject(path.join(rootDir, "apps/admin"));

    expect(web.uiSdk).toEqual({
      coreVersion: "0.1.0-beta.24",
      reactVersion: "0.1.0-beta.24",
      supported: true,
    });
    // The package's own declaration wins over the hoisted one.
    expect(admin.uiSdk).toEqual({
      coreVersion: "0.1.0-beta.24",
      reactVersion: "0.1.0-beta.25",
      supported: true,
    });
    expect(web.warnings).not.toContain(MISSING_COMPONENTS_JSON_WARNING);
  });

  it("ignores an unreadable workspace root package.json", async () => {
    const rootDir = await createTempDir();
    await writeFixtureFile(rootDir, "pnpm-lock.yaml", "lockfileVersion: 9\n");
    await writeFixtureFile(rootDir, "package.json", "{ not json\n");
    await writeFixtureFile(
      rootDir,
      "apps/web/package.json",
      `${JSON.stringify({ dependencies: { react: "19.2.4" } })}\n`
    );

    const project = await discoverProject(path.join(rootDir, "apps/web"));

    expect(project.packageManagerRoot).toBe(rootDir);
    expect(project.uiSdk).toBeNull();
    expect(project.warnings).toEqual([MISSING_COMPONENTS_JSON_WARNING]);
  });
});

describe("UI SDK in the report", () => {
  it("carries uiSdk in a schema 11 report", async () => {
    const fixture = track(await createUiSdkFixture({ typesReact: true }));
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);

    expect(AUDIT_REPORT_SCHEMA_VERSION).toBe(11);
    expect(report.schemaVersion).toBe(11);
    expect(report.uiSdk).toEqual({
      coreVersion: DEFAULT_UI_SDK_VERSION,
      reactVersion: DEFAULT_UI_SDK_VERSION,
      supported: true,
    });
    expect(AuditReportSchema.parse(report).uiSdk).toEqual(report.uiSdk);
    expect(JSON.parse(JSON.stringify(report)).uiSdk).toEqual(report.uiSdk);
  });

  it("omits uiSdk from reports for projects without UI SDK", async () => {
    const fixture = track(await createRuleFixture());
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);

    expect(Object.keys(report)).toEqual(NON_UI_SDK_REPORT_KEYS);
    expect(Object.keys(JSON.parse(JSON.stringify(report)))).toEqual(
      NON_UI_SDK_REPORT_KEYS
    );
  });

  it("accepts a schema 11 report with a null uiSdk", () => {
    const shape = AuditReportSchema.shape.uiSdk;

    expect(shape.parse(null)).toBeNull();
    expect(shape.parse(undefined)).toBeUndefined();
    expect(() => shape.parse({ reactVersion: "1" })).toThrow();
  });

  it("carries uiSdk into a workspace report when any package uses it", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        {
          files: { "index.html": INDEX_HTML, "src/App.tsx": APP_SOURCE },
          packageJson: {
            dependencies: {
              "@ui-sdk/core": "0.1.0-beta.24",
              "@ui-sdk/react": "0.1.0-beta.24",
              react: "19.2.4",
              "react-dom": "19.2.4",
            },
          },
          path: "apps/agent",
          preset: "none",
        },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.workspace?.applicationCount).toBe(2);
    expect(report.uiSdk).toEqual({
      coreVersion: "0.1.0-beta.24",
      reactVersion: "0.1.0-beta.24",
      supported: true,
    });
    expect(report.warnings).not.toContain(
      `apps/agent: ${MISSING_COMPONENTS_JSON_WARNING}`
    );
  });

  it("omits uiSdk from a workspace report when no package uses it", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.uiSdk).toBeUndefined();
    expect(Object.keys(report)).toEqual(NON_UI_SDK_REPORT_KEYS);
  });
});

describe("shadcn checks for UI SDK apps", () => {
  it("drops the shadcn warning and check for a UI SDK app without components.json", async () => {
    const fixture = track(await createUiSdkFixture());
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);
    const finding = getFinding(report, "shadcn-config-present");

    expect(report.warnings).not.toContain(MISSING_COMPONENTS_JSON_WARNING);
    expect(finding).toMatchObject({
      evidence: [{ message: UI_SDK_NOT_SHADCN_MESSAGE }],
      impactsScore: false,
      status: "not-applicable",
    });
    expect(report.shadcn).toEqual({
      confidence: "low",
      configPath: null,
      style: null,
    });
  });

  it("still checks components.json when a UI SDK app has one", async () => {
    const fixture = track(await createUiSdkFixture());
    await fixture.write("components.json", COMPONENTS_JSON);
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);

    expect(report.uiSdk).not.toBeUndefined();
    expect(report.shadcn.configPath).toBe("components.json");
    expect(getFinding(report, "shadcn-config-present")?.status).toBe("pass");
  });

  it("still fails an unparseable components.json in a UI SDK app", async () => {
    const fixture = track(await createUiSdkFixture());
    await fixture.write("components.json", "{ not-json }\n");
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);

    expect(report.warnings).toContain(UNPARSEABLE_COMPONENTS_JSON_WARNING);
    expect(getFinding(report, "shadcn-config-present")).toMatchObject({
      evidence: [
        { message: "components.json was not found or could not be parsed." },
      ],
      status: "fail",
    });
  });

  it("keeps the warning and failure for a plain React app", async () => {
    const fixture = track(await createRuleFixture());
    await fixture.write("src/App.tsx", APP_SOURCE);

    const report = await scanProject(fixture.rootDir);

    expect(report.warnings).toEqual([MISSING_COMPONENTS_JSON_WARNING]);
    expect(getFinding(report, "shadcn-config-present")).toEqual({
      category: "foundation",
      confidence: "high",
      description:
        "Checks whether the app has a parseable shadcn components.json.",
      evidence: [
        { message: "components.json was not found or could not be parsed." },
      ],
      id: "shadcn-config-present",
      impactsScore: true,
      maxScore: 4,
      packageDir: null,
      remediation:
        "Add or repair components.json so the CLI can resolve shadcn aliases and registry settings.",
      roast: null,
      score: 0,
      severity: "warning",
      status: "fail",
      title: "shadcn config present",
    });
  });

  it("scores a shadcn app with UI SDK exactly like the same app without it", async () => {
    const shadcnOnly = track(
      await createRuleFixture({ react: "19.2.4", "react-dom": "19.2.4" })
    );
    const withUiSdk = track(await createUiSdkFixture());

    for (const fixture of [shadcnOnly, withUiSdk]) {
      await fixture.write("components.json", COMPONENTS_JSON);
      await fixture.write("src/App.tsx", APP_SOURCE);
    }

    // The UI SDK rules (`requires: "ui-sdk"`) run only for the UI SDK app;
    // every other rule must score both apps the same.
    const sharedRules = defaultRules.filter(
      (rule) => rule.requires !== "ui-sdk"
    );
    const shadcnReport = await runAudit(shadcnOnly.rootDir, {
      rules: sharedRules,
    });
    const uiSdkReport = await runAudit(withUiSdk.rootDir, {
      rules: sharedRules,
    });

    expect(uiSdkReport.findings).toEqual(shadcnReport.findings);
    expect(uiSdkReport.warnings).toEqual(shadcnReport.warnings);
    // A UI SDK app also lists the agent-ready category, not applicable while
    // it has no rules, so it can't move the score.
    const [agentReady, ...otherCategories] = uiSdkReport.categories;
    expect(agentReady).toMatchObject({ applicable: false, id: "agent-ready" });
    expect(otherCategories).toEqual(shadcnReport.categories);
    expect(uiSdkReport.score).toBe(shadcnReport.score);
    expect(uiSdkReport.agentReady).toBeNull();
  });
});
