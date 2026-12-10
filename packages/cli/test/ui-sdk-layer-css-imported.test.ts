import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkLayerCssImportedRule } from "../src/rules/ui-sdk-layer-css-imported";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
  type UiSdkFixtureOptions,
} from "./rule-fixture";

const APP = `import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Save</Button>;
}
`;
const VITE_ENTRY = `import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
createRoot(document.getElementById("root")!).render(<App />);
`;
const LAYER = '@import "@ui-sdk/core/layer.css";';
const TAILWIND = '@import "tailwindcss";';

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
});

const createFixture = async (
  files: Record<string, string>,
  options?: UiSdkFixtureOptions
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture(options);
  fixtures.push(fixture);
  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }
  return fixture;
};

/** A Vite app whose `src/index.css` is the global stylesheet. */
const createViteFixture = (
  css: string | null,
  files: Record<string, string> = {}
): Promise<RuleFixture> =>
  createFixture({
    "src/App.tsx": APP,
    "src/main.tsx": VITE_ENTRY,
    ...(css === null ? {} : { "src/index.css": css }),
    ...files,
  });

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkLayerCssImportedRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

describe("ui-sdk-layer-css-imported", () => {
  it("passes when the global stylesheet imports layer.css above Tailwind", async () => {
    const fixture = await createViteFixture(`${LAYER}\n${TAILWIND}\n`);
    const finding = await runRule(fixture.rootDir, uiSdkLayerCssImportedRule);

    expect(finding.status).toBe("pass");
    expect(finding.evidence).toEqual([
      {
        filePath: "src/index.css",
        line: 1,
        message: "`src/index.css` imports `@ui-sdk/core/layer.css`.",
      },
    ]);
  });

  it("accepts web.css, which bundles layer.css", async () => {
    const fixture = await createViteFixture(
      `@import url("@ui-sdk/core/web.css");\n${TAILWIND}\n`
    );

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("accepts an import from the app's JavaScript", async () => {
    const fixture = await createViteFixture(`${TAILWIND}\n`, {
      "src/main.tsx": `import "@ui-sdk/core/layer.css";\n${VITE_ENTRY}`,
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("pass");
    expect(result.evidence?.[0]).toMatchObject({
      filePath: "src/main.tsx",
      line: 1,
    });
  });

  it("fails when the global stylesheet doesn't import it, as an advisory at launch", async () => {
    const fixture = await createViteFixture(`/* ${LAYER} */\n${TAILWIND}\n`);
    const result = await runDirect(fixture.rootDir);

    expect(result).toEqual({
      evidence: [
        {
          filePath: expect.stringContaining("index.css"),
          line: 1,
          message:
            "The global stylesheet `src/index.css` doesn't import `@ui-sdk/core/layer.css`, which UI SDK components need.",
        },
      ],
      remediation:
        'Add `@import "@ui-sdk/core/layer.css";` at the top of `src/index.css`, above `@import "tailwindcss";`.',
      roast: undefined,
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkLayerCssImportedRule);
    expect(finding).toMatchObject({
      confidence: "low",
      impactsScore: false,
      maxScore: 2,
      severity: "warning",
      status: "advisory",
    });
  });

  it("advises when layer.css comes after Tailwind", async () => {
    const fixture = await createViteFixture(`${TAILWIND}\n${LAYER}\n`);
    const result = await runDirect(fixture.rootDir);

    expect(result).toMatchObject({
      evidence: [{ filePath: expect.stringContaining("index.css"), line: 2 }],
      remediation:
        'Move `@import "@ui-sdk/core/layer.css";` above `@import "tailwindcss";` in `src/index.css`.',
      status: "advisory",
    });
  });

  it("follows the global stylesheet's local imports in cascade order", async () => {
    const before = await createViteFixture(
      `@import "./ui-sdk.css";\n${TAILWIND}\n`,
      { "src/ui-sdk.css": `${LAYER}\n` }
    );
    expect((await runDirect(before.rootDir)).status).toBe("pass");

    const after = await createViteFixture(
      `${TAILWIND}\n@import "./ui-sdk.css";\n`,
      { "src/ui-sdk.css": `${LAYER}\n` }
    );
    expect((await runDirect(after.rootDir)).status).toBe("advisory");
  });

  it("finds the stylesheet the root layout imports", async () => {
    const files = {
      "app/layout.tsx": `import "./styles/main.css";
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`,
      "app/page.tsx": `import { Button } from "@ui-sdk/react/button";
export default function Page() { return <Button>Save</Button>; }
`,
    };
    const options = { dependencies: { next: "16.2.10" } };
    const missing = await createFixture(
      { ...files, "app/styles/main.css": `${TAILWIND}\n` },
      options
    );
    expect((await runDirect(missing.rootDir)).evidence?.[0]?.message).toBe(
      "The global stylesheet `app/styles/main.css` doesn't import `@ui-sdk/core/layer.css`, which UI SDK components need."
    );

    const present = await createFixture(
      { ...files, "app/styles/main.css": `${LAYER}\n${TAILWIND}\n` },
      options
    );
    expect((await runDirect(present.rootDir)).status).toBe("pass");
  });

  it("advises when no global stylesheet is found", async () => {
    const fixture = await createViteFixture(null);
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("advisory");
    expect(result.evidence?.[0]?.message).toBe(
      "No global stylesheet was found, so shadscan can't check that `@ui-sdk/core/layer.css` is imported."
    );
  });

  it("advises for a CSS Modules-only project", async () => {
    const fixture = await createViteFixture(null, {
      "src/App.module.css": ".root { color: red; }\n",
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("advisory");
    expect(result.evidence?.[0]?.message).toBe(
      "The project uses only CSS Modules, so there is no global stylesheet to import `@ui-sdk/core/layer.css` from."
    );
  });

  it("is not applicable without UI SDK or without rendered UI SDK components", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      "export function App() { return <main />; }\n"
    );
    expect(await runDirect(plain.rootDir)).toEqual({
      evidence: [{ message: "This project doesn't use UI SDK." }],
      status: "not-applicable",
    });

    const unused = await createViteFixture(`${TAILWIND}\n`, {
      "src/App.tsx": "export function App() { return <main />; }\n",
    });
    expect(await runDirect(unused.rootDir)).toEqual({
      evidence: [{ message: "No UI SDK components are rendered." }],
      status: "not-applicable",
    });
  });
});
