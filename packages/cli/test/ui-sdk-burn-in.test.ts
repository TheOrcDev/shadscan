import { afterEach, describe, expect, it } from "vitest";
import { type AuditRule, runAudit } from "../src/audit";
import { defaultRules } from "../src/rules/default-rules";
import { pass } from "../src/rules/rule-result";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
} from "./rule-fixture";

const APP = `import { Button } from "@ui-sdk/react/button";
export function App() {
  return (
    <main>
      <h1>Settings</h1>
      <Button>Save</Button>
    </main>
  );
}
`;
const VITE_ENTRY = `import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
createRoot(document.getElementById("root")!).render(<App />);
`;

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
});

const passingRule = (overrides: Partial<AuditRule>): AuditRule => ({
  adapters: ["core"],
  category: "foundation",
  confidence: "low",
  description: "Always passes.",
  id: "burn-in-probe",
  maxScore: 3,
  run: () => pass("Everything is fine."),
  severity: "warning",
  title: "Burn-in probe",
  ...overrides,
});

const createUiSdkApp = async (): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture({ dependencies: { vite: "6.0.0" } });
  fixtures.push(fixture);
  await fixture.write("src/App.tsx", APP);
  await fixture.write("src/main.tsx", VITE_ENTRY);
  await fixture.write(
    "src/index.css",
    '@import "@ui-sdk/core/layer.css";\n@import "tailwindcss";\n'
  );
  return fixture;
};

describe("UI SDK rules in burn-in", () => {
  it("keeps a passing low-confidence UI SDK rule out of the score", async () => {
    const fixture = await createUiSdkApp();
    const finding = await runRule(
      fixture.rootDir,
      passingRule({ requires: "ui-sdk" })
    );

    expect(finding).toMatchObject({
      impactsScore: false,
      maxScore: 3,
      score: 3,
      status: "pass",
    });
  });

  it("treats every agent-ready rule as a UI SDK rule", async () => {
    const fixture = await createUiSdkApp();
    const finding = await runRule(
      fixture.rootDir,
      passingRule({ category: "agent-ready" })
    );

    expect(finding).toMatchObject({ impactsScore: false, status: "pass" });
  });

  it("still scores a promoted UI SDK rule and other low-confidence rules", async () => {
    const uiSdk = await createUiSdkApp();
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write("src/App.tsx", APP);

    const promoted = await runRule(
      uiSdk.rootDir,
      passingRule({ confidence: "high", requires: "ui-sdk" })
    );
    const lowConfidence = await runRule(plain.rootDir, passingRule({}));

    expect(promoted.impactsScore).toBe(true);
    expect(lowConfidence.impactsScore).toBe(true);
  });

  it("scores a UI SDK app the same with and without its UI SDK rules", async () => {
    const fixture = await createUiSdkApp();
    const sharedRules = defaultRules.filter(
      (rule) => rule.requires !== "ui-sdk" && rule.category !== "agent-ready"
    );

    const full = await runAudit(fixture.rootDir, { rules: defaultRules });
    const shared = await runAudit(fixture.rootDir, { rules: sharedRules });
    const uiSdkFindings = full.findings.filter((finding) =>
      finding.id.startsWith("ui-sdk-")
    );

    expect(uiSdkFindings.some((finding) => finding.status === "pass")).toBe(
      true
    );
    expect(uiSdkFindings.every((finding) => !finding.impactsScore)).toBe(true);
    expect(full.categories).toEqual(shared.categories);
    expect(full.score).toBe(shared.score);
    expect(full.agentReady).toBeNull();
  });
});
