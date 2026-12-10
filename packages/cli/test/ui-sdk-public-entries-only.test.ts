import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkPublicEntriesOnlyRule } from "../src/rules/ui-sdk-public-entries-only";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
  type UiSdkFixtureOptions,
} from "./rule-fixture";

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

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkPublicEntriesOnlyRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const app = (imports: string): string =>
  `${imports}\nexport function App() { return <main />; }\n`;

describe("ui-sdk-public-entries-only", () => {
  it("passes component entries, the core root and core stylesheets", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        [
          'import { Dialog, DialogTitle } from "@ui-sdk/react/dialog";',
          'import type { SelectProps } from "@ui-sdk/react/select";',
          'import { definePrimitive } from "@ui-sdk/core";',
          'import "@ui-sdk/core/layer.css";',
        ].join("\n")
      ),
    });
    const finding = await runRule(fixture.rootDir, uiSdkPublicEntriesOnlyRule);

    expect(finding.status).toBe("pass");
    expect(finding.evidence[0]?.message).toBe(
      "All 5 UI SDK imports use public entries."
    );
  });

  it("fails a dist path and maps it to the public entry", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        'import { Select } from "@ui-sdk/react/dist/components/select/index.js";'
      ),
    });
    const result = await runDirect(fixture.rootDir);

    expect(result).toEqual({
      evidence: [
        {
          filePath: "src/App.tsx",
          line: 1,
          message:
            "An import of `@ui-sdk/react/dist/components/select/index.js` is a path into the package's published files; import from `@ui-sdk/react/select` instead.",
        },
      ],
      remediation:
        "Import from `@ui-sdk/react/select` instead of `@ui-sdk/react/dist/components/select/index.js`.",
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkPublicEntriesOnlyRule);
    expect(finding).toMatchObject({
      confidence: "low",
      impactsScore: false,
      maxScore: 2,
      severity: "error",
      status: "advisory",
    });
  });

  it("fails the @ui-sdk/react root, mapping each part to its entry", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        'import { DialogTitle, SelectTrigger } from "@ui-sdk/react";'
      ),
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence?.map((item) => item.message)).toEqual([
      "An import of `@ui-sdk/react` is the package root, not a component entry; import from `@ui-sdk/react/dialog` instead.",
      "An import of `@ui-sdk/react` is the package root, not a component entry; import from `@ui-sdk/react/select` instead.",
    ]);
    expect(result.remediation).toBe(
      "Replace each import with the public entry its evidence names."
    );
  });

  it("fails internal paths and type-only imports from them", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        [
          'import { createStore } from "@ui-sdk/core/internal/store";',
          'import type { PartProps } from "@ui-sdk/react/dist/foundation/parts.js";',
        ].join("\n")
      ),
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence).toEqual([
      {
        filePath: "src/App.tsx",
        line: 1,
        message:
          "An import of `@ui-sdk/core/internal/store` is internal to UI SDK.",
      },
      {
        filePath: "src/App.tsx",
        line: 2,
        message:
          "A type-only import of `@ui-sdk/react/dist/foundation/parts.js` is a path into the package's published files.",
      },
    ]);
    expect(result.remediation).toContain("instead of a package root");
  });

  it("reports every offending import, including re-exports and dynamic imports", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        'const lazySelect = () => import("@ui-sdk/react/dist/components/select/index.js");'
      ),
      "src/ui.ts":
        'export { Dialog } from "@ui-sdk/react";\nexport * from "@ui-sdk/react/dist/components/tabs/index.js";\n',
    });
    const result = await runDirect(fixture.rootDir);

    expect(
      result.evidence?.map((item) => `${item.filePath}:${item.line}`)
    ).toEqual(["src/App.tsx:1", "src/ui.ts:1", "src/ui.ts:2"]);
  });

  it("fails an entry the manifest doesn't list", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app('import { Widget } from "@ui-sdk/react/widget";'),
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence?.[0]?.message).toBe(
      "An import of `@ui-sdk/react/widget` isn't a public entry."
    );
  });

  it("advises on an unlisted entry when the UI SDK version is outside the manifest", async () => {
    const fixture = await createFixture(
      { "src/App.tsx": app('import { Widget } from "@ui-sdk/react/widget";') },
      { version: "0.1.0-beta.20" }
    );
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("advisory");
    expect(result.evidence?.[0]?.message).toContain(
      "`@ui-sdk/react@0.1.0-beta.20` is outside the versions it covers"
    );

    // A dist path is never public, whatever the version.
    const distFixture = await createFixture(
      {
        "src/App.tsx": app(
          'import { Select } from "@ui-sdk/react/dist/select.js";'
        ),
      },
      { version: "0.1.0-beta.20" }
    );
    expect((await runDirect(distFixture.rootDir)).status).toBe("fail");
  });

  it("ignores other UI SDK framework packages", async () => {
    const fixture = await createFixture({
      "src/App.tsx": app(
        'import { Dialog } from "@ui-sdk/react/dialog";\nimport { thing } from "@ui-sdk/vue";'
      ),
    });

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("is not applicable without UI SDK or without UI SDK imports", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write("src/App.tsx", app(""));
    expect(await runDirect(plain.rootDir)).toEqual({
      evidence: [{ message: "This project doesn't use UI SDK." }],
      status: "not-applicable",
    });

    const unused = await createFixture({ "src/App.tsx": app("") });
    expect((await runDirect(unused.rootDir)).evidence?.[0]?.message).toBe(
      "No `@ui-sdk/react` or `@ui-sdk/core` imports were found."
    );
  });
});
