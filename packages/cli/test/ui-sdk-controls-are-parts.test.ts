import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkControlsArePartsRule } from "../src/rules/ui-sdk-controls-are-parts";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
} from "./rule-fixture";

const REMEDIATION =
  "Use `Button` from `@ui-sdk/react/button` (or `Input`, `Textarea` or `Select` inside a `Field`).";

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
});

const createFixture = async (
  files: Record<string, string>
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture();
  fixtures.push(fixture);
  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }
  return fixture;
};

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkControlsArePartsRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const runApp = async (source: string): Promise<AuditRuleResult> => {
  const fixture = await createFixture({ "src/App.tsx": source });
  return runDirect(fixture.rootDir);
};

describe("ui-sdk-controls-are-parts", () => {
  it("passes when every control is a part, including native render elements", async () => {
    const fixture = await createFixture({
      "src/App.tsx": `import Link from "next/link";
import { Button } from "@ui-sdk/react/button";
import { Checkbox } from "@ui-sdk/react/checkbox";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
export function Settings() {
  return (
    <form>
      <input type="hidden" name="token" value="abc" />
      <Field>
        <FieldLabel>Email</FieldLabel>
        <Input type="email" />
      </Field>
      <Checkbox render={(props) => <button {...props}>Remember me</button>} />
      <Button render={<button type="submit" />}>Save</Button>
      <Button render={<Link href="/help" />}>Help</Button>
    </form>
  );
}
`,
    });
    const finding = await runRule(fixture.rootDir, uiSdkControlsArePartsRule);

    expect(finding).toMatchObject({
      category: "agent-ready",
      evidence: [
        {
          message:
            "Files that render UI SDK components use UI SDK parts for every button and form control.",
        },
      ],
      impactsScore: false,
      status: "pass",
    });
  });

  it("fails native controls next to UI SDK parts, as an advisory at launch", async () => {
    const fixture = await createFixture({
      "src/App.tsx": `import { Button } from "@ui-sdk/react/button";
export function Wizard() {
  return (
    <div>
      <Button>Continue</Button>
      <button type="button">Back</button>
      <input type="checkbox" />
    </div>
  );
}
`,
    });

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          message:
            "2 controls in files that render UI SDK components aren't UI SDK parts, so agents can't use them.",
        },
        {
          filePath: "src/App.tsx",
          line: 6,
          message:
            "`<button>` isn't a UI SDK part, so agents can't see or press it: use `Button`.",
        },
        {
          filePath: "src/App.tsx",
          line: 7,
          message:
            "`<input>` isn't a UI SDK part, so agents can't see or fill it: use `Checkbox`.",
        },
      ],
      remediation: REMEDIATION,
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkControlsArePartsRule);
    expect(finding).toMatchObject({ impactsScore: false, status: "advisory" });
  });

  it("fails a bare FieldControl but not one inside an Input", async () => {
    const result =
      await runApp(`import { Field, FieldControl, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
export function Department() {
  return (
    <>
      <Field>
        <FieldLabel>Department</FieldLabel>
        <FieldControl render={<select />} name="department" />
      </Field>
      <Field>
        <FieldLabel>Name</FieldLabel>
        <Input><FieldControl /></Input>
      </Field>
    </>
  );
}
`);

    expect(result.status).toBe("fail");
    expect(result.evidence?.slice(1)).toEqual([
      {
        filePath: "src/App.tsx",
        line: 8,
        message:
          "`<FieldControl>` is a field's bare control, which agents can't see or fill: use `Input`, `Textarea` or `Select` inside the `Field`.",
      },
    ]);
  });

  it("checks components that UI SDK files mount", async () => {
    const fixture = await createFixture({
      "src/App.tsx": `import { Button } from "@ui-sdk/react/button";
import { Search } from "./Search";
export function App() {
  return <><Button>Go</Button><Search /></>;
}
`,
      "src/Search.tsx": `export function Search() {
  return <textarea aria-label="Query" />;
}
`,
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.evidence?.[1]).toEqual({
      filePath: "src/Search.tsx",
      line: 2,
      message:
        "`<textarea>` isn't a UI SDK part, so agents can't see or fill it: use `Textarea`.",
    });
  });

  it("lists the first 5 of many", async () => {
    const buttons = Array.from(
      { length: 7 },
      (_, index) => `      <button type="button">Step ${index}</button>`
    ).join("\n");
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function Steps() {
  return (
    <div>
      <Button>Done</Button>
${buttons}
    </div>
  );
}
`);

    expect(result.evidence).toHaveLength(6);
    expect(result.evidence?.[0]?.message).toBe(
      "7 controls in files that render UI SDK components aren't UI SDK parts, so agents can't use them; the first 5 are listed."
    );
  });

  it("is an advisory when the native controls are hidden from agents on purpose", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function Recovery() {
  return (
    <section data-agent-hidden>
      <Button>Copy</Button>
      <input readOnly value="1234-5678" aria-label="Recovery code" />
    </section>
  );
}
`);

    expect(result).toMatchObject({
      evidence: [
        {
          message:
            "1 native control sits inside `data-agent-hidden`, so it's hidden from agents on purpose.",
        },
        { filePath: "src/App.tsx", line: 6 },
      ],
      status: "advisory",
    });
  });

  it("ignores files that use another UI SDK binding", async () => {
    const fixture = await createFixture({
      "src/App.tsx": `import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Go</Button>;
}
`,
      "src/solid/Panel.tsx": `import { Button } from "@ui-sdk/solid/button";
export function Panel() {
  return <div><Button>Go</Button><button type="button">Plain</button></div>;
}
`,
    });

    expect((await runDirect(fixture.rootDir)).status).toBe("pass");
  });

  it("is not applicable when no UI SDK components are rendered", async () => {
    const result =
      await runApp(`import { createAgent } from "@ui-sdk/react/agent";
export const agent = createAgent();
export function App() {
  return <button type="button">Go</button>;
}
`);

    expect(result).toEqual({
      evidence: [
        {
          filePath: undefined,
          line: undefined,
          message: "No UI SDK components are rendered.",
        },
      ],
      status: "not-applicable",
    });
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      'export function App() { return <button type="button">Go</button>; }\n'
    );

    expect((await runDirect(plain.rootDir)).evidence?.[0]?.message).toBe(
      "This project doesn't use UI SDK."
    );
  });
});
