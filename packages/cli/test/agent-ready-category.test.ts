import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_READY_CATEGORY,
  AUDIT_CATEGORIES,
  AuditReportSchema,
  type AuditRule,
  CATEGORY_DETAILS,
  createAuditReport,
  runAudit,
} from "../src/audit";
import { ScanInputSchema, ScanResultSchema } from "../src/mcp/contracts";
import { renderAgentPrompt } from "../src/render-agent-prompt";
import { scanProject } from "../src/scan";
import { scanWorkspace } from "../src/scan-workspace";
import { createFinding, createProject } from "./fixtures/prompt-report";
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

const NON_AGENT_READY_CATEGORIES = [
  "foundation",
  "interaction",
  "states",
  "accessibility",
  "forms",
  "production-polish",
];

const UI_SDK_DISCOVERY = {
  coreVersion: DEFAULT_UI_SDK_VERSION,
  reactVersion: DEFAULT_UI_SDK_VERSION,
  supported: true,
};

const fixtures: RuleFixture[] = [];

const track = (fixture: RuleFixture): RuleFixture => {
  fixtures.push(fixture);
  return fixture;
};

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
  await cleanupWorkspaceFixtures();
});

const createRule = (overrides: Partial<AuditRule>): AuditRule => ({
  adapters: ["core"],
  category: AGENT_READY_CATEGORY,
  confidence: "high",
  description: "Test rule.",
  id: "agent-ready-test-rule",
  maxScore: 10,
  run: () => ({ status: "pass" }),
  severity: "warning",
  title: "Agent-ready test rule",
  ...overrides,
});

const failingAgentReadyRule = createRule({
  id: "agent-ready-failing",
  run: () => ({
    evidence: [{ message: "A control has no agent name." }],
    remediation: "Name the control.",
    status: "fail",
  }),
  title: "controls are named",
});
const passingFoundationRule = createRule({
  category: "foundation",
  id: "foundation-passing",
  title: "foundation passes",
});
const failingFoundationRule = createRule({
  category: "foundation",
  id: "foundation-failing",
  run: () => ({ status: "fail" }),
  severity: "error",
  title: "foundation fails",
});

describe("the agent-ready category", () => {
  it("leads the category list as Agent-ready UI with weight 40", () => {
    expect(AUDIT_CATEGORIES[0]).toBe("agent-ready");
    expect(CATEGORY_DETAILS["agent-ready"]).toEqual({
      title: "Agent-ready UI",
      weight: 40,
    });
  });

  it("is left out of a report for a project without UI SDK", async () => {
    const fixture = track(await createRuleFixture());
    await fixture.write(
      "src/App.tsx",
      "export default function App() { return <main>Hi</main>; }\n"
    );

    const report = await scanProject(fixture.rootDir);

    expect(report.agentReady).toBeNull();
    expect(report.categories.map(({ id }) => id)).toEqual(
      NON_AGENT_READY_CATEGORIES
    );
    expect(report.scope.categories).toEqual(NON_AGENT_READY_CATEGORIES);
    expect(
      report.findings.some(({ category }) => category === "agent-ready")
    ).toBe(false);
  });

  it("is listed first, not applicable, for a UI SDK project with no agent-ready rules", async () => {
    const fixture = track(await createUiSdkFixture());
    await fixture.write(
      "src/App.tsx",
      "export default function App() { return <main>Hi</main>; }\n"
    );

    const report = await scanProject(fixture.rootDir);

    expect(report.agentReady).toBeNull();
    expect(report.categories[0]).toEqual({
      applicable: false,
      id: "agent-ready",
      maxScore: 0,
      percentage: null,
      score: 0,
      title: "Agent-ready UI",
      weight: 40,
    });
    expect(report.scope.categories).toEqual([...AUDIT_CATEGORIES]);
  });

  it("is not listed for a project that declares only @ui-sdk/core", async () => {
    const fixture = track(
      await createRuleFixture({
        "@ui-sdk/core": DEFAULT_UI_SDK_VERSION,
        react: "19.2.4",
      })
    );

    const report = await runAudit(fixture.rootDir, {
      rules: [failingAgentReadyRule, passingFoundationRule],
    });

    expect(report.findings.map(({ id }) => id)).toEqual(["foundation-passing"]);
    expect(report.categories.map(({ id }) => id)).toEqual(
      NON_AGENT_READY_CATEGORIES
    );
    expect(report.agentReady).toBeNull();
  });

  it("never runs an agent-ready rule for a project without UI SDK", async () => {
    const fixture = track(await createRuleFixture());
    let calls = 0;
    const rule = createRule({
      run: () => {
        calls += 1;
        return { status: "fail" };
      },
    });

    const report = await runAudit(fixture.rootDir, {
      rules: [rule, passingFoundationRule],
    });

    expect(calls).toBe(0);
    expect(report.findings.map(({ id }) => id)).toEqual(["foundation-passing"]);
    expect(report.score).toBe(100);
    expect(report.agentReady).toBeNull();
  });

  it("runs a requires: ui-sdk rule in another category only for UI SDK projects", async () => {
    let calls = 0;
    const uiSdkFoundationRule = createRule({
      category: "foundation",
      id: "ui-sdk-foundation",
      requires: "ui-sdk",
      run: () => {
        calls += 1;
        return { status: "fail" };
      },
    });
    const rules = [uiSdkFoundationRule, passingFoundationRule];

    const plain = track(await createRuleFixture());
    const coreOnly = track(
      await createRuleFixture({
        "@ui-sdk/core": DEFAULT_UI_SDK_VERSION,
        react: "19.2.4",
      })
    );
    for (const fixture of [plain, coreOnly]) {
      const report = await runAudit(fixture.rootDir, { rules });
      expect(report.findings.map(({ id }) => id)).toEqual([
        "foundation-passing",
      ]);
    }
    expect(calls).toBe(0);

    const uiSdk = track(await createUiSdkFixture());
    const report = await runAudit(uiSdk.rootDir, { rules });
    expect(calls).toBe(1);
    expect(report.findings.map(({ id }) => id)).toEqual([
      "ui-sdk-foundation",
      "foundation-passing",
    ]);
  });

  it("scores the agentReady headline and weighs it into the overall score", async () => {
    const fixture = track(await createUiSdkFixture());

    const report = await runAudit(fixture.rootDir, {
      rules: [
        failingAgentReadyRule,
        createRule({ id: "agent-ready-passing", maxScore: 30 }),
        passingFoundationRule,
      ],
    });

    expect(report.agentReady).toEqual({ grade: "C", score: 75 });
    expect(report.categories[0]).toMatchObject({
      applicable: true,
      id: "agent-ready",
      maxScore: 40,
      percentage: 75,
      score: 30,
    });
    // (30 agent-ready + 20 foundation) / (40 + 20) active weight.
    expect(report.score).toBe(83);
    expect(AuditReportSchema.parse(report).agentReady).toEqual(
      report.agentReady
    );
  });

  it("keeps the headline null when agent-ready rules are advisory-only", async () => {
    const fixture = track(await createUiSdkFixture());

    const report = await runAudit(fixture.rootDir, {
      rules: [
        createRule({ confidence: "low", run: () => ({ status: "fail" }) }),
      ],
    });

    expect(report.findings[0]?.status).toBe("advisory");
    expect(report.agentReady).toBeNull();
    expect(report.categories[0]).toMatchObject({
      applicable: false,
      id: "agent-ready",
    });
  });

  it("is listed and scoped alone under --category agent-ready without UI SDK", async () => {
    const fixture = track(await createRuleFixture());

    const report = await scanProject(fixture.rootDir, {
      category: "agent-ready",
    });

    expect(report.findings).toEqual([]);
    expect(report.score).toBeNull();
    expect(report.agentReady).toBeNull();
    expect(report.scope.categories).toEqual(["agent-ready"]);
    expect(report.categories.map(({ id }) => id)).toEqual([
      ...AUDIT_CATEGORIES,
    ]);
    expect(report.agentHandoff.verification.shadscanCommand).toContain(
      "--category agent-ready"
    );
  });

  it("runs only agent-ready rules under --category agent-ready", async () => {
    const fixture = track(await createUiSdkFixture());

    const report = await runAudit(fixture.rootDir, {
      category: "agent-ready",
      rules: [failingAgentReadyRule, failingFoundationRule],
    });

    expect(report.findings.map(({ id }) => id)).toEqual([
      "agent-ready-failing",
    ]);
    expect(report.agentReady).toEqual({ grade: "F", score: 0 });
    expect(report.score).toBe(0);
  });
});

describe("agent-ready work in the handoff", () => {
  it("leads the work items and suggests the ui-sdk skill", async () => {
    const fixture = track(await createUiSdkFixture());

    const report = await runAudit(fixture.rootDir, {
      rules: [failingFoundationRule, failingAgentReadyRule],
    });
    const { suggestedSkills, workItems } = report.agentHandoff;

    // The foundation failure is P0 and would otherwise sort first.
    expect(workItems.map(({ priority }) => priority)).toEqual(["P1", "P0"]);
    expect(workItems.map(({ id }) => id)).toEqual([
      "agent-ready-failing",
      "foundation-failing",
    ]);
    expect(suggestedSkills).toContain("ui-sdk");

    const prompt = renderAgentPrompt(report);
    expect(prompt.indexOf('"id": "agent-ready-failing"')).toBeLessThan(
      prompt.indexOf('"id": "foundation-failing"')
    );
  });

  it("does not suggest the ui-sdk skill without agent-ready work", async () => {
    const fixture = track(await createUiSdkFixture());

    const report = await runAudit(fixture.rootDir, {
      rules: [failingFoundationRule, createRule({ id: "agent-ready-pass" })],
    });

    expect(report.agentHandoff.suggestedSkills).not.toContain("ui-sdk");
  });

  it("lists agent-ready when pooled findings carry it, even without UI SDK on the root", () => {
    const report = createAuditReport({
      durationMs: 1,
      findings: [
        createFinding({
          category: "agent-ready",
          id: "agent-ready-pooled",
          packageDir: "apps/web",
        }),
      ],
      project: createProject(),
    });

    expect(report.categories[0]?.id).toBe("agent-ready");
    expect(report.agentReady).toEqual({ grade: "F", score: 0 });
    expect(report.agentHandoff.suggestedSkills).toContain("ui-sdk");
  });
});

describe("agent-ready in a workspace report", () => {
  it("is listed when any package uses UI SDK, with a null headline without rules", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/admin", preset: "vite" },
        {
          packageJson: {
            dependencies: {
              "@ui-sdk/core": DEFAULT_UI_SDK_VERSION,
              "@ui-sdk/react": DEFAULT_UI_SDK_VERSION,
              react: "19.2.4",
              "react-dom": "19.2.4",
            },
          },
          path: "apps/web",
          preset: "vite",
        },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.uiSdk).toEqual(UI_SDK_DISCOVERY);
    expect(report.categories[0]?.id).toBe("agent-ready");
    expect(report.agentReady).toBeNull();
  });

  it("is left out of a workspace without UI SDK", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/admin", preset: "vite" },
        { path: "apps/web", preset: "next" },
      ],
    });

    const report = await scanWorkspace(rootDir);

    expect(report.agentReady).toBeNull();
    expect(report.categories.map(({ id }) => id)).toEqual(
      NON_AGENT_READY_CATEGORIES
    );
    expect(report.scope.categories).toEqual(NON_AGENT_READY_CATEGORIES);
  });
});

describe("agent-ready in the MCP contracts", () => {
  it("accepts the category and carries the headline", () => {
    expect(ScanInputSchema.parse({ category: "agent-ready" })).toEqual({
      category: "agent-ready",
    });
    expect(ScanResultSchema.shape.agentReady.parse(null)).toBeNull();
    expect(
      ScanResultSchema.shape.agentReady.parse({ grade: "A", score: 95 })
    ).toEqual({ grade: "A", score: 95 });
  });
});
