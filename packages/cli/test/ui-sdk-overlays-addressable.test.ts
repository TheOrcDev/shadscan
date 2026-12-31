import { afterEach, describe, expect, it } from "vitest";
import type { AuditRuleResult } from "../src/audit";
import { discoverProject } from "../src/discovery";
import { uiSdkOverlaysAddressableRule } from "../src/rules/ui-sdk-overlays-addressable";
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
  uiSdkOverlaysAddressableRule.run({
    filesystemRoot: rootDir,
    project: await discoverProject(rootDir),
  });

const runApp = async (source: string): Promise<AuditRuleResult> =>
  runDirect((await createFixture(source)).rootDir);

const messages = (result: AuditRuleResult): string[] =>
  (result.evidence ?? []).map((item) => item.message);

const INVOICES = `import { Button } from "@ui-sdk/react/button";
import { createDialogController, Dialog, DialogContent, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
const reminder = createDialogController();
export function Invoices({ invoices }: { invoices: { id: string; customer: string }[] }) {
  return (
    <>
      <ul>
        {invoices.map((invoice) => (
          <li key={invoice.id}>
            <DialogTrigger controller={reminder} payload={invoice} aria-label={\`Remind \${invoice.customer}\`}>
              Remind
            </DialogTrigger>
          </li>
        ))}
      </ul>
      <Dialog controller={reminder}>
        <DialogContent KEEP>
          <DialogTitle>Send a reminder</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}
`;

describe("ui-sdk-overlays-addressable", () => {
  it("passes when overlays and supporting components can be named", async () => {
    const fixture =
      await createFixture(`${INVOICES.replace("KEEP", "keepMounted")}
import { Accordion, AccordionItem, AccordionTrigger } from "@ui-sdk/react/accordion";
import { Avatar, AvatarFallback } from "@ui-sdk/react/avatar";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
export function People({ people }: { people: { id: string; name: string }[] }) {
  return (
    <>
      {people.map((person) => (
        <div key={person.id}>
          <Avatar role="img" aria-label={person.name}><AvatarFallback>JD</AvatarFallback></Avatar>
          <Avatar aria-hidden="true" />
          <Menu>
            <MenuTrigger aria-label={\`Actions for \${person.name}\`}>…</MenuTrigger>
            <MenuContent><MenuItem>Remove</MenuItem></MenuContent>
          </Menu>
        </div>
      ))}
      <Tooltip>
        <TooltipTrigger aria-label="Archive">A</TooltipTrigger>
        <TooltipContent>Archive</TooltipContent>
      </Tooltip>
      <Accordion aria-label="Questions">
        <AccordionItem value="a"><AccordionTrigger>Billing</AccordionTrigger></AccordionItem>
        <AccordionItem value="b"><AccordionTrigger>Security</AccordionTrigger></AccordionItem>
      </Accordion>
    </>
  );
}
`);
    const finding = await runRule(
      fixture.rootDir,
      uiSdkOverlaysAddressableRule
    );

    expect(finding).toMatchObject({
      category: "agent-ready",
      evidence: [
        {
          message:
            "All 6 UI SDK dialog, menu, tooltip, avatar and accordion roots can be found by name.",
        },
      ],
      impactsScore: false,
      status: "pass",
    });
  });

  it("fails a dialog with several triggers and no keepMounted, as an advisory at launch", async () => {
    const fixture = await createFixture(INVOICES.replace(" KEEP", ""));

    expect(await runDirect(fixture.rootDir)).toEqual({
      evidence: [
        {
          filePath: "src/App.tsx",
          line: 17,
          message:
            "`<Dialog>` has several triggers and `<DialogContent>` has no `keepMounted`, so the dialog has no name while it's closed.",
        },
      ],
      remediation:
        "Put `keepMounted` on `<DialogContent>`, so its title names the dialog while it's closed.",
      status: "fail",
    });

    const finding = await runRule(
      fixture.rootDir,
      uiSdkOverlaysAddressableRule
    );
    expect(finding).toMatchObject({ impactsScore: false, status: "advisory" });
  });

  it("fails a per-row menu trigger with the same name in every row", async () => {
    const result =
      await runApp(`import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
export function Rows({ rows }: { rows: { id: string }[] }) {
  return rows.map((row) => (
    <Menu key={row.id}>
      <MenuTrigger>Actions</MenuTrigger>
      <MenuContent><MenuItem>Delete</MenuItem></MenuContent>
    </Menu>
  ));
}
`);

    expect(result.status).toBe("fail");
    expect(messages(result)).toEqual([
      "`<MenuTrigger>` \"Actions\" is named the same in every row, so agents can't tell the rows' menus apart.",
    ]);
  });

  it("is an advisory when one menu is shared between rows", async () => {
    const result =
      await runApp(`import { createMenuController, Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
const actions = createMenuController();
export function Rows({ rows }: { rows: { id: string; name: string }[] }) {
  return (
    <>
      {rows.map((row) => (
        <MenuTrigger key={row.id} controller={actions} payload={row} aria-label={\`Actions for \${row.name}\`}>…</MenuTrigger>
      ))}
      <Menu controller={actions}><MenuContent><MenuItem>Delete</MenuItem></MenuContent></Menu>
    </>
  );
}
`);

    expect(result).toMatchObject({
      evidence: [
        {
          line: 7,
          message:
            "`<MenuTrigger>` renders once per row, but its Menu doesn't: a Menu can't take a name of its own, so a shared one can't tell rows apart.",
        },
      ],
      status: "advisory",
    });
  });

  it("fails a shared tooltip, an unnamed avatar and an unnamed accordion", async () => {
    const result =
      await runApp(`import { Accordion, AccordionItem, AccordionTrigger } from "@ui-sdk/react/accordion";
import { Avatar, AvatarImage } from "@ui-sdk/react/avatar";
import { createTooltipController, Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
const tip = createTooltipController();
export function Page() {
  return (
    <>
      <TooltipTrigger controller={tip} aria-label="Bold">B</TooltipTrigger>
      <TooltipTrigger controller={tip} aria-label="Italic">I</TooltipTrigger>
      <Tooltip controller={tip}><TooltipContent>Format</TooltipContent></Tooltip>
      <Avatar><AvatarImage src="/jane.png" alt="Jane" /></Avatar>
      <Accordion>
        <AccordionItem value="a"><AccordionTrigger>Billing</AccordionTrigger></AccordionItem>
        <AccordionItem value="b"><AccordionTrigger>Security</AccordionTrigger></AccordionItem>
      </Accordion>
    </>
  );
}
`);

    expect(messages(result)).toEqual([
      "`<Tooltip>` is shared by several triggers and has no `aria-label`, so agents see it without a name.",
      '`<Avatar>` has no `role="img"` with an `aria-label`, so agents see an unnamed component.',
      "`<Accordion>` has several sections and no `aria-label`, so agents see it without a name.",
    ]);
  });

  it("leaves an accordion whose sections come from a list alone", async () => {
    const result =
      await runApp(`import { Accordion, AccordionItem, AccordionTrigger } from "@ui-sdk/react/accordion";
export function Faq({ items }: { items: { value: string; label: string }[] }) {
  return (
    <Accordion>
      {items.map((item) => (
        <AccordionItem key={item.value} value={item.value}><AccordionTrigger>{item.label}</AccordionTrigger></AccordionItem>
      ))}
    </Accordion>
  );
}
`);

    expect(result.status).toBe("pass");
  });

  it("is an advisory when the dialog content or a spread is out of sight", async () => {
    const result = await runApp(`import { Avatar } from "@ui-sdk/react/avatar";
import { Dialog, DialogTrigger } from "@ui-sdk/react/dialog";
import { InviteContent } from "./invite";
export function Invite(props: React.ComponentProps<typeof Avatar>) {
  return (
    <>
      <Dialog>
        <DialogTrigger>Invite</DialogTrigger>
        <DialogTrigger>Add people</DialogTrigger>
        <InviteContent />
      </Dialog>
      <Avatar {...props} />
    </>
  );
}
`);

    expect(result.status).toBe("advisory");
    expect(messages(result)).toEqual([
      "`<Dialog>` has several triggers, but its `DialogContent` is rendered elsewhere, so `keepMounted` can't be checked.",
      "A spread on <Avatar> can't be read statically, so it may set any prop.",
    ]);
  });

  it("is not applicable without overlays", async () => {
    const result = await runApp(`import { Button } from "@ui-sdk/react/button";
export function App() {
  return <Button>Go</Button>;
}
`);

    expect(result.evidence?.[0]?.message).toBe(
      "No UI SDK dialogs, menus, tooltips, avatars or accordions are rendered."
    );
  });

  it("is not applicable without UI SDK", async () => {
    const plain = await createRuleFixture();
    fixtures.push(plain);
    await plain.write(
      "src/App.tsx",
      "export function App() { return <dialog open>Hi</dialog>; }\n"
    );

    expect((await runDirect(plain.rootDir)).evidence?.[0]?.message).toBe(
      "This project doesn't use UI SDK."
    );
  });
});
