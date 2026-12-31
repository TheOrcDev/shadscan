import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkAgentContextPresentRule } from "../src/rules/ui-sdk-agent-context-present";
import {
  createRuleFixture,
  createUiSdkFixture,
  DEFAULT_UI_SDK_VERSION,
  type RuleFixture,
  runRule,
} from "./rule-fixture";
import {
  cleanupWorkspaceFixtures,
  createWorkspaceFixture,
} from "./workspace-fixture";

const APP = `import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Save</Button>;
}
`;
const AGENTS_NOTE =
  "Before using ui-sdk, follow the ui-sdk skill if it's installed, and read node_modules/@ui-sdk/react/docs/llms.txt.";
const REMEDIATION = `Add this note to \`AGENTS.md\`: "${AGENTS_NOTE}" If your coding agent supports skills, also run \`npx skills@latest add vercel-labs/ui --skill ui-sdk\`.`;

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
  await cleanupWorkspaceFixtures();
});

const createFixture = async (
  files: Record<string, string> = {}
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture();
  fixtures.push(fixture);
  await fixture.write("src/App.tsx", APP);
  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }
  return fixture;
};

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkAgentContextPresentRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

describe("ui-sdk-agent-context-present", () => {
  it("passes when AGENTS.md points at the shipped llms.txt", async () => {
    const fixture = await createFixture({
      "AGENTS.md": `# Agents\n\n${AGENTS_NOTE}\n`,
    });
    const finding = await runRule(
      fixture.rootDir,
      uiSdkAgentContextPresentRule
    );

    expect(finding).toMatchObject({
      evidence: [
        {
          filePath: "AGENTS.md",
          line: 3,
          message:
            "`AGENTS.md` points coding agents at `@ui-sdk/react/docs/llms.txt`.",
        },
      ],
      impactsScore: false,
      status: "pass",
    });
  });

  it("accepts CLAUDE.md and Cursor rules", async () => {
    const claude = await createFixture({
      "CLAUDE.md": "Read node_modules/@ui-sdk/react/docs/llms.txt first.\n",
    });
    const cursor = await createFixture({
      ".cursor/rules/ui.mdc":
        "---\ndescription: UI\n---\nRead node_modules/@ui-sdk/react/docs/llms.txt.\n",
    });

    expect((await runDirect(claude.rootDir)).evidence?.[0]).toMatchObject({
      filePath: expect.stringContaining("CLAUDE.md"),
      line: 1,
    });
    expect((await runDirect(cursor.rootDir)).evidence?.[0]).toMatchObject({
      filePath: expect.stringContaining(".cursor"),
      line: 4,
    });
  });

  it("passes when the ui-sdk skill is installed", async () => {
    const fixture = await createFixture({
      ".agents/skills/ui-sdk/SKILL.md": "---\nname: ui-sdk\n---\n",
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("pass");
    expect(result.evidence?.[0]?.message).toBe(
      "The `ui-sdk` skill is installed (`.agents/skills/ui-sdk/SKILL.md`)."
    );
  });

  it("passes when skills-lock.json records the skill", async () => {
    const fixture = await createFixture({
      "skills-lock.json": JSON.stringify({
        skills: { "ui-sdk": { source: "vercel-labs/ui" } },
        version: 1,
      }),
    });

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("fails when skills-lock.json records only other skills", async () => {
    const fixture = await createFixture({
      "skills-lock.json": JSON.stringify({
        skills: { "react-best-practices": { source: "vercel-labs/agent" } },
      }),
    });

    expect((await runDirect(fixture.rootDir)).status).toBe("fail");
  });

  it("passes for a workspace package when the root AGENTS.md has the note", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        {
          files: { "src/App.tsx": APP },
          packageJson: {
            dependencies: {
              "@ui-sdk/core": DEFAULT_UI_SDK_VERSION,
              "@ui-sdk/react": DEFAULT_UI_SDK_VERSION,
              react: "19.2.4",
              "react-dom": "19.2.4",
            },
          },
          path: "apps/web",
          preset: "none",
        },
      ],
      rootPackageJson: { packageManager: "pnpm@11.15.1" },
    });
    await writeFile(path.join(rootDir, "AGENTS.md"), `${AGENTS_NOTE}\n`);

    const finding = await runRule(
      path.join(rootDir, "apps/web"),
      uiSdkAgentContextPresentRule
    );

    expect(finding.status).toBe("pass");
    expect(finding.evidence).toEqual([
      {
        line: 1,
        message:
          "the workspace root's `AGENTS.md` points coding agents at `@ui-sdk/react/docs/llms.txt`.",
      },
    ]);
  });

  it("is an advisory when AGENTS.md points at the online docs instead", async () => {
    const fixture = await createFixture({
      "AGENTS.md":
        "# Agents\n\nFor UI SDK, read https://ui-sdk.dev/llms.txt.\n",
    });

    expect(await runDirect(fixture.rootDir)).toEqual({
      confidence: "low",
      evidence: [
        {
          filePath: expect.stringContaining("AGENTS.md"),
          line: 3,
          message:
            "`AGENTS.md` mentions UI SDK but doesn't point at `node_modules/@ui-sdk/react/docs/llms.txt`, the docs that match the installed version.",
        },
      ],
      remediation: REMEDIATION,
      status: "advisory",
    });
  });

  it("fails when AGENTS.md says nothing about UI SDK, as an advisory at launch", async () => {
    const fixture = await createFixture({
      "AGENTS.md": "# Agents\n\nRun pnpm test before committing.\n",
    });

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          filePath: expect.stringContaining("AGENTS.md"),
          line: 1,
          message:
            "`AGENTS.md` doesn't point coding agents at `node_modules/@ui-sdk/react/docs/llms.txt`, and the `ui-sdk` skill isn't installed.",
        },
      ],
      remediation: REMEDIATION,
      roast: undefined,
      status: "fail",
    });

    const finding = await runRule(
      fixture.rootDir,
      uiSdkAgentContextPresentRule
    );

    expect(finding).toMatchObject({
      category: "agent-ready",
      impactsScore: false,
      status: "advisory",
    });
  });

  it("fails when there is no agent context at all", async () => {
    const fixture = await createFixture();
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence).toEqual([
      {
        filePath: undefined,
        line: undefined,
        message:
          "No `AGENTS.md` or `CLAUDE.md` points coding agents at the UI SDK docs, and the `ui-sdk` skill isn't installed.",
      },
    ]);
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write("AGENTS.md", `${AGENTS_NOTE}\n`);

    expect(await runDirect(plain.rootDir)).toEqual({
      evidence: [
        {
          filePath: undefined,
          line: undefined,
          message: "This project doesn't use UI SDK.",
        },
      ],
      status: "not-applicable",
    });
  });
});
