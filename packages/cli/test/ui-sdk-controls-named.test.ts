import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkControlsNamedRule } from "../src/rules/ui-sdk-controls-named";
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
  uiSdkControlsNamedRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const runApp = async (source: string): Promise<AuditRuleResult> => {
  const fixture = await createFixture({ "src/App.tsx": source });
  return runDirect(fixture.rootDir);
};

const messages = (result: AuditRuleResult): string[] =>
  (result.evidence ?? []).map((item) => item.message);

const SETTINGS = `import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { Switch } from "@ui-sdk/react/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { TrashIcon } from "./icons";

export function Settings({ t }: { t: (key: string) => string }) {
  return (
    <Tabs defaultValue="profile">
      <TabsList aria-label="Settings">
        <TabsTab value="profile">Profile</TabsTab>
        <TabsTab value="billing">{t("billing")}</TabsTab>
      </TabsList>
      <TabsPanel value="profile">
        <Field>
          <FieldLabel>Project name</FieldLabel>
          <Input name="project" />
        </Field>
        <Field>
          <FieldLabel>Plan</FieldLabel>
          <Select defaultValue="free">
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="free">Free</SelectItem>
              <SelectItem value="pro">Pro</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <label>
          <Switch name="digest" /> Weekly digest
        </label>
        <Button aria-label="Delete project">
          <TrashIcon />
        </Button>
        <Button>{t("save")}</Button>
        <Dialog>
          <DialogTrigger render={<Button />}>Rename</DialogTrigger>
          <DialogContent>
            <DialogTitle>Rename project</DialogTitle>
            <DialogClose aria-label="Close" />
          </DialogContent>
        </Dialog>
      </TabsPanel>
    </Tabs>
  );
}
`;

describe("ui-sdk-controls-named", () => {
  it("passes when every control has a label part, text or aria-label", async () => {
    const fixture = await createFixture({ "src/App.tsx": SETTINGS });
    const finding = await runRule(fixture.rootDir, uiSdkControlsNamedRule);

    expect(finding).toMatchObject({
      category: "agent-ready",
      evidence: [{ message: "All 13 rendered UI SDK controls have a name." }],
      impactsScore: false,
      status: "pass",
    });
  });

  it("fails an icon-only Button, as an advisory at launch", async () => {
    const source = `import { Button } from "@ui-sdk/react/button";
import { TrashIcon } from "lucide-react";
export function Row() {
  return (
    <Button onClick={() => {}}>
      <TrashIcon />
    </Button>
  );
}
`;
    const fixture = await createFixture({ "src/Row.tsx": source });

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          filePath: "src/Row.tsx",
          line: 5,
          message:
            "`<Button>` has no accessible name: it shows no text and has no `aria-label`.",
        },
      ],
      remediation:
        "Give `<Button>` visible text, or an `aria-label` when it shows only an icon.",
      status: "fail",
    });

    const finding = await runRule(fixture.rootDir, uiSdkControlsNamedRule);
    expect(finding).toMatchObject({ impactsScore: false, status: "advisory" });
  });

  it("lists the first 10 unnamed controls and counts the rest", async () => {
    const buttons = Array.from(
      { length: 12 },
      () => "      <Button><svg /></Button>"
    ).join("\n");
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function Toolbar() {
  return (
    <div>
${buttons}
    </div>
  );
}
`);

    expect(result.evidence).toHaveLength(11);
    expect(result.evidence?.at(-1)).toEqual({
      filePath: "src/App.tsx",
      line: 15,
      message: "2 more UI SDK controls like these, from here on.",
    });
  });

  it("fails an item named only by aria-label, which items ignore", async () => {
    const result =
      await runApp(`import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { AlignLeftIcon } from "./icons";
export function Align() {
  return (
    <Field>
      <FieldLabel>Alignment</FieldLabel>
      <Select defaultValue="left">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="left" aria-label="Left"><AlignLeftIcon /></SelectItem>
        </SelectContent>
      </Select>
    </Field>
  );
}
`);

    expect(result.status).toBe("fail");
    expect(messages(result)).toEqual([
      "`<SelectItem>` is named only by `aria-label`, and `aria-label` on an item is ignored: items are named by their visible text.",
    ]);
  });

  it("names a control from the FieldLabel in its own Field only", async () => {
    const result =
      await runApp(`import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
export function Form() {
  return (
    <form>
      <Field>
        <FieldLabel>Email</FieldLabel>
        <Input type="email" />
      </Field>
      <Field>
        <Textarea name="notes" />
      </Field>
    </form>
  );
}
`);

    expect(messages(result)).toEqual([
      "`<Textarea>` has no name: no `FieldLabel` in its `Field`, no label part or `Label`, and no `aria-label`.",
    ]);
    expect(result.remediation).toBe(
      "Put `<Textarea>` in a `Field` with a `FieldLabel`, or give it an `aria-label`."
    );
  });

  it("accepts the other ways the docs name controls", async () => {
    const result = await runApp(`import { useId } from "react";
import { Label } from "@ui-sdk/react/label";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { RadioGroup, Radio } from "@ui-sdk/react/radio";
import { Select, SelectLabel, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Slider, SliderControl, SliderThumb } from "@ui-sdk/react/slider";
import { Checkbox } from "@ui-sdk/react/checkbox";
import { Field, FieldLegend, FieldSet } from "@ui-sdk/react/field";
export function Controls() {
  const id = useId();
  return (
    <div>
      <NumberInput>
        <NumberInputDecrement aria-label="Decrease">-</NumberInputDecrement>
        <NumberInputControl aria-label="Quantity" />
        <NumberInputIncrement aria-label="Increase">+</NumberInputIncrement>
      </NumberInput>
      <Select>
        <SelectLabel>Role</SelectLabel>
        <SelectTrigger><SelectValue /></SelectTrigger>
      </Select>
      <Slider>
        <SliderControl><SliderThumb aria-label="Volume" /></SliderControl>
      </Slider>
      <Label htmlFor={id}>Shipping speed</Label>
      <RadioGroup id={id}><Radio value="standard" /></RadioGroup>
      <FieldSet>
        <FieldLegend>Plan</FieldLegend>
        <RadioGroup><Radio value="monthly" /></RadioGroup>
      </FieldSet>
      <Label><Checkbox /> Accept terms</Label>
    </div>
  );
}
`);

    expect(result).toMatchObject({ status: "pass" });
  });

  it("accepts the names the upstream examples rely on", async () => {
    const result =
      await runApp(`import { Autocomplete, AutocompleteInput, AutocompleteItem, AutocompleteItemText, AutocompleteList } from "@ui-sdk/react/autocomplete";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { Rating, RatingItem } from "@ui-sdk/react/rating";
import { createSelectController, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Toast, ToastAction, ToastRegion } from "@ui-sdk/react/toast";
import { Toolbar, ToolbarButton } from "@ui-sdk/react/toolbar";
const status = createSelectController();
export function Examples({ toaster }: { toaster: never }) {
  return (
    <>
      <Field>
        <FieldLabel>Status</FieldLabel>
        <SelectTrigger controller={status}><SelectValue /></SelectTrigger>
      </Field>
      <Select controller={status}>
        <SelectContent><SelectItem value="open">Open</SelectItem></SelectContent>
      </Select>
      <Toolbar aria-label="View">
        <Select>
          <ToolbarButton render={<SelectTrigger />} aria-label="Zoom"><SelectValue /></ToolbarButton>
        </Select>
      </Toolbar>
      <Rating value={4} readOnly getValueLabel={(value) => \`Rated \${value}\`}>
        <RatingItem />
      </Rating>
      <FileInput><FileInputTrigger>Browse Files</FileInputTrigger></FileInput>
      <Autocomplete>
        <AutocompleteInput aria-label="Search" />
        <AutocompleteList>
          <AutocompleteItem value="react"><AutocompleteItemText /></AutocompleteItem>
        </AutocompleteList>
      </Autocomplete>
      <ToastRegion toaster={toaster}>
        <Toast><ToastAction data-variant="solid" /></Toast>
      </ToastRegion>
    </>
  );
}
`);

    expect(result).toMatchObject({ status: "pass" });
  });

  it("names dialog content by its title", async () => {
    const result =
      await runApp(`import { AlertDialog, AlertDialogContent, AlertDialogTrigger } from "@ui-sdk/react/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
export function Dialogs() {
  return (
    <>
      <Dialog><DialogContent><DialogTitle>Invite</DialogTitle></DialogContent></Dialog>
      <AlertDialog>
        <AlertDialogTrigger>Delete</AlertDialogTrigger>
        <AlertDialogContent><p>Are you sure?</p></AlertDialogContent>
      </AlertDialog>
    </>
  );
}
`);

    expect(result.status).toBe("fail");
    expect(messages(result)).toEqual([
      "`<AlertDialogContent>` has no `AlertDialogTitle` and no `aria-label`, so it has no name.",
    ]);
    expect(result.remediation).toBe(
      "Add a `<AlertDialogTitle>` inside `<AlertDialogContent>`, or give it an `aria-label`."
    );
  });

  it("fails a tab list without aria-label", async () => {
    const result =
      await runApp(`import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
export function Nav() {
  return (
    <Tabs>
      <TabsList><TabsTab value="a">Account</TabsTab></TabsList>
    </Tabs>
  );
}
`);

    expect(messages(result)).toEqual([
      "`<TabsList>` has no `aria-label`, so its tabs have no name.",
    ]);
  });

  it("fails a createParts group root without aria-label", async () => {
    const fixture = await createFixture({
      "src/rating.ts": `import { definePrimitive } from "@ui-sdk/core";
export const rating = definePrimitive({
  name: "rating",
  state: () => ({ value: 0 }),
  slots: (slot) => ({
    root: slot({ role: "radiogroup" }),
    star: slot({ role: "radio" }),
  }),
  agent: { actions: [] },
});
`,
      "src/rating-parts.ts": `import { createParts } from "@ui-sdk/react/primitive";
import { rating } from "./rating";
export const { Root: RatingRoot, Star: RatingStar } = createParts(rating, {
  root: "div",
  star: "button",
});
`,
      "src/App.tsx": `import { RatingRoot, RatingStar } from "./rating-parts";
export function App() {
  return (
    <>
      <RatingRoot aria-label="Rating"><RatingStar value="1">1</RatingStar></RatingRoot>
      <RatingRoot><RatingStar value="1">1</RatingStar></RatingRoot>
    </>
  );
}
`,
    });
    const result = await runDirect(fixture.rootDir);

    expect(result.status).toBe("fail");
    expect(result.evidence).toEqual([
      {
        filePath: "src/App.tsx",
        line: 6,
        message:
          '`<RatingRoot>` has role "radiogroup" and no `aria-label`: a group doesn\'t take its name from the text inside it.',
      },
      {
        filePath: "src/rating.ts",
        line: 6,
        message:
          "The root slot of the primitive behind `<RatingRoot>` is defined here.",
      },
    ]);
  });

  it("counts dynamic text and aria-label as a name", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
import { MenuItem } from "@ui-sdk/react/menu";
export function Actions({ label, items }: { label: string; items: { id: string; title: string }[] }) {
  return (
    <>
      <Button aria-label={label} />
      <Button>{label}</Button>
      <Button>{items.length > 0 ? "Clear" : <span>Empty</span>}</Button>
      {items.map((item) => <MenuItem key={item.id}>{item.title}</MenuItem>)}
    </>
  );
}
`);

    expect(result.status).toBe("pass");
  });

  it("is an advisory when a spread or component may supply the name", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogContent } from "@ui-sdk/react/dialog";
import { SaveLabel } from "./labels";
export function IconButton(props: React.ComponentProps<typeof Button>) {
  return <Button {...props} />;
}
export function Save() {
  return <Button><SaveLabel /></Button>;
}
export function Invite() {
  return <Dialog><DialogContent><InviteHeader /></DialogContent></Dialog>;
}
function InviteHeader() {
  return <h2>Invite</h2>;
}
`);

    expect(result.status).toBe("advisory");
    expect(messages(result)).toEqual([
      "A spread on <Button> can't be read statically, so it may set any prop.",
      "`<Button>` shows only `<SaveLabel>`, a component whose text can't be read statically.",
      "`<DialogContent>` renders <InviteHeader>, which may hold its title.",
    ]);
  });

  it("skips controls hidden from agents", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function Codes() {
  return (
    <div data-agent-hidden>
      <Button><svg /></Button>
    </div>
  );
}
`);

    expect(result).toEqual({
      evidence: [
        {
          filePath: undefined,
          line: undefined,
          message: "No UI SDK controls that need a name are rendered.",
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
      "export function App() { return <button><svg /></button>; }\n"
    );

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
