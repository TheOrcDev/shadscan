import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkPackagesAlignedRule } from "../src/rules/ui-sdk-packages-aligned";
import { scanProject } from "../src/scan";
import { getUiSdkManifest } from "../src/ui-sdk/manifest";
import {
  createRuleFixture,
  createUiSdkFixture,
  DEFAULT_UI_SDK_VERSION,
  type RuleFixture,
  runRule,
  type UiSdkFixtureOptions,
} from "./rule-fixture";
import {
  cleanupWorkspaceFixtures,
  createWorkspaceFixture,
} from "./workspace-fixture";

const APP_SOURCE = `import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Save</Button>;
}
`;
const TSCONFIG = `${JSON.stringify({ compilerOptions: { jsx: "react-jsx" } })}\n`;

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
  await cleanupWorkspaceFixtures();
});

const createFixture = async (
  options?: UiSdkFixtureOptions,
  files: Record<string, string> = {}
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture(options);
  fixtures.push(fixture);
  await fixture.write("src/App.tsx", APP_SOURCE);
  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }
  return fixture;
};

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkPackagesAlignedRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

describe("ui-sdk-packages-aligned", () => {
  it("passes when both packages share a version on React 19", async () => {
    const fixture = await createFixture();
    const finding = await runRule(fixture.rootDir, uiSdkPackagesAlignedRule);

    expect(finding.status).toBe("pass");
    expect(finding.evidence[0]).toMatchObject({
      filePath: "package.json",
      line: expect.any(Number),
    });
  });

  it("passes a TypeScript app with @types/react 19.2.10", async () => {
    const fixture = await createFixture(
      { typesReact: true },
      {
        "tsconfig.json": TSCONFIG,
      }
    );

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("fails when @ui-sdk/core is missing, as an advisory at launch", async () => {
    const fixture = await createRuleFixture({
      "@ui-sdk/react": DEFAULT_UI_SDK_VERSION,
      react: "19.2.4",
      "react-dom": "19.2.4",
    });
    fixtures.push(fixture);
    await fixture.write("src/App.tsx", APP_SOURCE);

    const result = await runDirect(fixture.rootDir);
    expect(result.status).toBe("fail");
    expect(result.remediation).toBe(
      `Install \`@ui-sdk/core@${DEFAULT_UI_SDK_VERSION}\` next to \`@ui-sdk/react\`.`
    );

    const finding = await runRule(fixture.rootDir, uiSdkPackagesAlignedRule);
    expect(finding).toMatchObject({
      confidence: "low",
      impactsScore: false,
      maxScore: 3,
      severity: "error",
      status: "advisory",
    });
  });

  it("fails a ^ range against an exact version", async () => {
    const fixture = await createFixture({
      dependencies: { "@ui-sdk/core": `^${DEFAULT_UI_SDK_VERSION}` },
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence?.[0]?.message).toContain(
      `\`@ui-sdk/core@^${DEFAULT_UI_SDK_VERSION}\` doesn't match \`@ui-sdk/react@${DEFAULT_UI_SDK_VERSION}\``
    );
    expect(result.remediation).toContain(
      `Install \`@ui-sdk/core@${DEFAULT_UI_SDK_VERSION}\` next to \`@ui-sdk/react\``
    );
  });

  it("treats an = or v prefix as the same exact version", async () => {
    const fixture = await createFixture({
      dependencies: { "@ui-sdk/core": `=${DEFAULT_UI_SDK_VERSION}` },
    });

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("fails React and react-dom below 19", async () => {
    const fixture = await createFixture({
      dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" },
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence?.map((item) => item.message)).toEqual([
      "`react@^18.3.1` is below React 19, which UI SDK requires.",
      "`react-dom@^18.3.1` is below React 19, which UI SDK requires.",
    ]);
    expect(result.remediation).toBe(
      "Upgrade `react` to 19 or newer. Upgrade `react-dom` to 19 or newer."
    );
  });

  it("fails @types/react below 19.2.10 only when TypeScript is used", async () => {
    const withoutTsconfig = await createFixture({
      dependencies: { "@types/react": "19.2.2" },
    });
    expect((await runDirect(withoutTsconfig.rootDir)).status).toBe("pass");

    const withTsconfig = await createFixture(
      { dependencies: { "@types/react": "19.2.2" } },
      { "tsconfig.json": TSCONFIG }
    );
    const result = await runDirect(withTsconfig.rootDir);
    expect(result.status).toBe("fail");
    expect(result.remediation).toBe(
      "Upgrade `@types/react` to 19.2.10 or newer."
    );

    // A range that can reach 19.2.10 passes: declared ranges, not the lockfile.
    const caretRange = await createFixture(
      { dependencies: { "@types/react": "^19.0.0" } },
      { "tsconfig.json": TSCONFIG }
    );
    expect((await runDirect(caretRange.rootDir)).status).toBe("pass");
  });

  it("advises when a range can't be compared", async () => {
    for (const range of ["workspace:*", "catalog:", "latest"]) {
      const fixture = await createFixture({
        dependencies: { "@ui-sdk/core": range },
      });
      const finding = await runRule(fixture.rootDir, uiSdkPackagesAlignedRule);

      expect(finding.status).toBe("advisory");
      expect(finding.evidence[0]?.message).toBe(
        `\`@ui-sdk/core@${range}\` isn't a semver range, so shadscan can't compare it.`
      );
      expect((await runDirect(fixture.rootDir)).status).toBe("advisory");
    }
  });

  it("advises when the version is outside the supported range, naming both", async () => {
    const fixture = await createFixture({ version: "0.1.0-beta.20" });
    const result = await runDirect(fixture.rootDir);
    const { supportedRange } = getUiSdkManifest();

    expect(result.status).toBe("advisory");
    expect(result.evidence?.[0]?.message).toContain(
      "`@ui-sdk/react@0.1.0-beta.20`"
    );
    expect(result.evidence?.[0]?.message).toContain(`\`${supportedRange}\``);
  });

  it("passes when the monorepo hoists @ui-sdk/core to the root", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        {
          files: { "src/App.tsx": APP_SOURCE },
          packageJson: {
            dependencies: {
              "@ui-sdk/react": DEFAULT_UI_SDK_VERSION,
              react: "19.2.4",
              "react-dom": "19.2.4",
            },
          },
          path: "apps/web",
          preset: "none",
        },
      ],
      rootPackageJson: {
        devDependencies: { "@ui-sdk/core": DEFAULT_UI_SDK_VERSION },
        packageManager: "pnpm@11.15.1",
      },
    });
    const appDir = path.join(rootDir, "apps/web");
    const finding = await runRule(appDir, uiSdkPackagesAlignedRule);

    expect(finding.status).toBe("pass");
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    expect(await runDirect(plain.rootDir)).toEqual({
      evidence: [{ message: "This project doesn't use UI SDK." }],
      status: "not-applicable",
    });

    // Only @ui-sdk/core: no React bindings for the rule to check.
    const coreOnly = await createRuleFixture({
      "@ui-sdk/core": DEFAULT_UI_SDK_VERSION,
      react: "19.2.4",
    });
    fixtures.push(coreOnly);
    expect((await runDirect(coreOnly.rootDir)).status).toBe("not-applicable");
  });

  it("adds no finding to the report of a project without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      "export function App() { return <main />; }\n"
    );
    const report = await scanProject(plain.rootDir);

    expect(
      report.findings.filter((finding) => finding.id.startsWith("ui-sdk-"))
    ).toEqual([]);

    const uiSdk = await createFixture();
    const uiSdkReport = await scanProject(uiSdk.rootDir);
    expect(
      uiSdkReport.findings.find(
        (finding) => finding.id === "ui-sdk-packages-aligned"
      )?.status
    ).toBe("pass");
  });
});
