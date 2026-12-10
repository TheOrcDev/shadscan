import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkLinksPressableRule } from "../src/rules/ui-sdk-links-pressable";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
} from "./rule-fixture";

const AGENT = `"use client";
import { createAgent } from "@ui-sdk/react/agent";
export const agent = createAgent({
  allow: (step) => (step.confirm ? window.confirm(step.confirm) : true),
});
`;
const REMEDIATION =
  'Render each link agents should follow through a `Button`, like `<Button render={<Link href="/settings" />}>Settings</Button>`.';

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
});

const createFixture = async (
  files: Record<string, string>
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture({
    dependencies: { next: "16.0.0" },
  });
  fixtures.push(fixture);
  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }
  return fixture;
};

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkLinksPressableRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const runApp = async (source: string): Promise<AuditRuleResult> =>
  runDirect(
    (await createFixture({ "src/agent.ts": AGENT, "src/App.tsx": source }))
      .rootDir
  );

describe("ui-sdk-links-pressable", () => {
  it("passes when navigation links render through a part, whatever the prose links", async () => {
    const fixture = await createFixture({
      "src/agent.ts": AGENT,
      "src/App.tsx": `import Link from "next/link";
import { Button } from "@ui-sdk/react/button";
export function Shell() {
  return (
    <>
      <nav aria-label="Main">
        <Button render={<Link href="/" />}>Home</Button>
        <Button render={<a href="/docs" />}>Docs</Button>
      </nav>
      <p>Read the <a href="/terms">terms</a>.</p>
      <footer><nav aria-label="Legal"><Link href="/privacy">Privacy</Link></nav></footer>
    </>
  );
}
`,
    });
    const finding = await runRule(fixture.rootDir, uiSdkLinksPressableRule);

    expect(finding).toMatchObject({
      category: "agent-ready",
      evidence: [
        {
          message:
            "2 of 4 links in files that render UI SDK components are rendered through a part, so agents can press them.",
        },
      ],
      impactsScore: false,
      severity: "info",
      status: "pass",
    });
  });

  it("fails navigation and call-to-action links agents can't press, as an advisory at launch", async () => {
    const fixture = await createFixture({
      "src/agent.ts": AGENT,
      "src/App.tsx": `import Link from "next/link";
import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
export function Shell() {
  return (
    <>
      <nav aria-label="Main">
        <Link href="/settings">Settings</Link>
      </nav>
      <Dialog>
        <DialogTrigger render={<Button />}>Upgrade</DialogTrigger>
        <DialogContent>
          <DialogTitle>Upgrade</DialogTitle>
          <a href="/billing">Go to billing</a>
        </DialogContent>
      </Dialog>
    </>
  );
}
`,
    });

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          message:
            "0 of 2 links in files that render UI SDK components are rendered through a part, so agents can press them.",
        },
        {
          filePath: "src/App.tsx",
          line: 8,
          message:
            "`<Link>` is in the app's navigation, but it isn't a UI SDK part, so agents can't find or press it.",
        },
        {
          filePath: "src/App.tsx",
          line: 14,
          message:
            "`<a>` is a primary call to action, but it isn't a UI SDK part, so agents can't find or press it.",
        },
      ],
      remediation: REMEDIATION,
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkLinksPressableRule);
    expect(finding).toMatchObject({ impactsScore: false, status: "advisory" });
  });

  it("counts links in a UI SDK navigation menu and a card", async () => {
    const result = await runApp(`import { Link } from "react-router";
import { NavigationMenu, NavigationMenuItem, NavigationMenuList } from "@ui-sdk/react/navigation-menu";
import { Card } from "./card";
export function Header() {
  return (
    <>
      <NavigationMenu>
        <NavigationMenuList>
          <NavigationMenuItem><Link to="/pricing">Pricing</Link></NavigationMenuItem>
        </NavigationMenuList>
      </NavigationMenu>
      <Card><Link to="/start">Start free</Link></Card>
    </>
  );
}
`);

    expect(result.status).toBe("fail");
    expect(result.evidence?.slice(1).map((item) => item.line)).toEqual([9, 12]);
  });

  it("is not applicable without an agent bridge", async () => {
    const fixture = await createFixture({
      "src/App.tsx": `import { Button } from "@ui-sdk/react/button";
export function App() {
  return <nav><a href="/">Home</a><Button>Go</Button></nav>;
}
`,
    });

    expect((await runDirect(fixture.rootDir)).evidence?.[0]?.message).toBe(
      "No agent bridge (`createAgent`) is set up, so agents don't press links yet."
    );
  });

  it("is not applicable without links", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Go</Button>;
}
`);

    expect(result.evidence?.[0]?.message).toBe(
      "No links are rendered in files that use UI SDK."
    );
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      'export function App() { return <nav><a href="/">Home</a></nav>; }\n'
    );

    expect((await runDirect(plain.rootDir)).evidence?.[0]?.message).toBe(
      "This project doesn't use UI SDK."
    );
  });
});
