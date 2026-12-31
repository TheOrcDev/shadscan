import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkLabelsUnambiguousRule } from "../src/rules/ui-sdk-labels-unambiguous";
import { toWords } from "../src/ui-sdk/label-collisions";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  runRule,
} from "./rule-fixture";

const fixtures: RuleFixture[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.cleanup();
  }
});

const createFixture = async (source: string): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture();
  fixtures.push(fixture);
  await fixture.write("src/App.tsx", source);
  return fixture;
};

/** The rule's own decision, before low confidence turns a fail advisory. */
const runDirect = async (rootDir: string): Promise<AuditRuleResult> =>
  uiSdkLabelsUnambiguousRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const runApp = async (source: string): Promise<AuditRuleResult> =>
  runDirect((await createFixture(source)).rootDir);

const FIELD_IMPORTS = `import { Field, FieldLabel, FieldLegend, FieldSet } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
`;

describe("ui-sdk-labels-unambiguous", () => {
  it("passes when names rendered together are distinct", async () => {
    const fixture =
      await createFixture(`${FIELD_IMPORTS}import { Button } from "@ui-sdk/react/button";
export function Checkout() {
  return (
    <form>
      <Field><FieldLabel>Tip amount</FieldLabel><Input /></Field>
      <Field><FieldLabel>Custom tip</FieldLabel><Input /></Field>
      <Button>Pay</Button>
    </form>
  );
}
export function Other() {
  return <Button>Pay now</Button>;
}
`);
    const finding = await runRule(fixture.rootDir, uiSdkLabelsUnambiguousRule);

    expect(finding).toMatchObject({
      category: "agent-ready",
      evidence: [
        {
          message:
            "The 4 static UI SDK control names rendered together don't collide.",
        },
      ],
      impactsScore: false,
      status: "pass",
    });
  });

  it('fails "Tip" beside "Custom tip", as an advisory at launch', async () => {
    const fixture = await createFixture(`${FIELD_IMPORTS}
export function Checkout() {
  return (
    <form>
      <Field><FieldLabel>Tip</FieldLabel><Input /></Field>
      <Field><FieldLabel>Custom tip</FieldLabel><Input /></Field>
    </form>
  );
}
`);

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          filePath: "src/App.tsx",
          line: 7,
          message:
            '`<Input>` "Tip" and `<Input>` "Custom tip" (line 8) collide: a step naming the shorter one matches both, since a label matches every label that holds its words.',
        },
      ],
      remediation:
        'Give `<Input>` "Tip" a word that `<Input>` "Custom tip" doesn\'t have, so a step naming it matches only one control.',
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkLabelsUnambiguousRule);
    expect(finding).toMatchObject({ impactsScore: false, status: "advisory" });
  });

  it("compares a button with a checkbox, and items within one menu", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
import { Checkbox } from "@ui-sdk/react/checkbox";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
export function Chores() {
  return (
    <>
      <Button>Water the plants</Button>
      <label><Checkbox /> Done today: Water the plants</label>
      <Menu>
        <MenuTrigger>File</MenuTrigger>
        <MenuContent>
          <MenuItem>Save</MenuItem>
          <MenuItem>Save as…</MenuItem>
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger>Edit</MenuTrigger>
        <MenuContent><MenuItem>Undo</MenuItem></MenuContent>
      </Menu>
    </>
  );
}
`);

    expect(result.status).toBe("fail");
    expect(result.evidence?.map((item) => item.message)).toEqual([
      '`<Button>` "Water the plants" and `<Checkbox>` "Done today: Water the plants" (line 8) collide: a step naming the shorter one matches both, since a label matches every label that holds its words.',
      '`<MenuItem>` "Save" and `<MenuItem>` "Save as…" (line 13) collide: a step naming the shorter one matches both, since a label matches every label that holds its words.',
    ]);
  });

  it("ignores accents and case", () => {
    expect([...toWords("Café  Menu")]).toEqual(["cafe", "menu"]);
  });

  it('lets a "Delete" trigger open a dialog with "Delete forever"', async () => {
    const result =
      await runApp(`import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogTitle, AlertDialogTrigger } from "@ui-sdk/react/alert-dialog";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
export function Danger() {
  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger>Delete</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>Delete the project?</AlertDialogTitle>
          <AlertDialogClose value="confirm">Delete forever</AlertDialogClose>
        </AlertDialogContent>
      </AlertDialog>
      <Popover>
        <PopoverTrigger>Share</PopoverTrigger>
        <PopoverContent><PopoverClose>Cancel</PopoverClose></PopoverContent>
      </Popover>
      <Popover>
        <PopoverTrigger>Publish</PopoverTrigger>
        <PopoverContent><PopoverClose>Cancel</PopoverClose></PopoverContent>
      </Popover>
    </>
  );
}
`);

    expect(result.status).toBe("pass");
  });

  it('is an advisory for two "Name" fields in two labelled sections', async () => {
    const result = await runApp(`${FIELD_IMPORTS}
export function Addresses() {
  return (
    <>
      <FieldSet>
        <FieldLegend>Billing</FieldLegend>
        <Field><FieldLabel>Name</FieldLabel><Input /></Field>
      </FieldSet>
      <FieldSet>
        <FieldLegend>Shipping</FieldLegend>
        <Field><FieldLabel>Name</FieldLabel><Input /></Field>
      </FieldSet>
    </>
  );
}
`);

    expect(result).toMatchObject({
      evidence: [
        {
          line: 9,
          message:
            '`<Input>` "Name" and `<Input>` "Name" (line 13) collide, but sit in different labelled sections ("Billing" and "Shipping").',
        },
      ],
      status: "advisory",
    });
  });

  it("is an advisory for a static name repeated once per row", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function People({ people }: { people: { id: string; name: string }[] }) {
  return (
    <ul>
      {people.map((person) => (
        <li key={person.id}>{person.name} <Button>Remove</Button></li>
      ))}
    </ul>
  );
}
`);

    expect(result).toMatchObject({
      evidence: [
        {
          line: 6,
          message:
            '`<Button>` "Remove" renders once per row with the same name; rows are likely told apart by their row text.',
        },
      ],
      status: "advisory",
    });
  });

  it("ignores parts that belong to their component's entry", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
import { NumberInput, NumberInputControl, NumberInputIncrement } from "@ui-sdk/react/number-input";
export function Quantity() {
  return (
    <>
      <NumberInput>
        <NumberInputControl aria-label="Quantity" />
        <NumberInputIncrement aria-label="Increase">+</NumberInputIncrement>
      </NumberInput>
      <Button>Increase limit</Button>
    </>
  );
}
`);

    expect(result.status).toBe("pass");
  });

  it("is not applicable without static names", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function Save({ label }: { label: string }) {
  return <Button>{label}</Button>;
}
`);

    expect(result.evidence?.[0]?.message).toBe(
      "No UI SDK controls with static names are rendered."
    );
    expect(result.status).toBe("not-applicable");
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      "export function App() { return <button>Go</button>; }\n"
    );

    expect((await runDirect(plain.rootDir)).evidence?.[0]?.message).toBe(
      "This project doesn't use UI SDK."
    );
  });
});
