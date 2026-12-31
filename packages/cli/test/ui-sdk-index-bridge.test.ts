import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupIndexFixtures,
  createIndexFixture,
  indexJson,
  indexProject,
} from "./ui-sdk-index-fixture";

type Json = Record<string, unknown>;

const pick = <Key extends string>(
  records: unknown,
  keys: readonly Key[]
): Record<Key, unknown>[] =>
  (records as Json[]).map(
    (record) =>
      Object.fromEntries(keys.map((key) => [key, record[key]])) as Record<
        Key,
        unknown
      >
  );

afterEach(cleanupIndexFixtures);

describe("getUiSdkIndex: createAgent sites", () => {
  it("records scope, use client, options and allow", async () => {
    const fixture = await createIndexFixture({
      "src/agent.ts": `"use client";
import { createAgent } from "@ui-sdk/react/agent";
import { askThePerson } from "./ask";

export const agent = createAgent({
  allow: (step, { signal }) =>
    step.confirm ? askThePerson(step.confirm, { signal }) : true,
  timeout: 1000,
});
export const local = createAgent({ allow: checkStep });
export const imported = createAgent({ allow: askThePerson });
export const member = createAgent({ allow: policies.allow, ...extra });
export const bare = createAgent();
export const fromOptions = createAgent(options);

function checkStep() {
  return false;
}
`,
      "src/provider.tsx": `import * as Agent from "@ui-sdk/react/agent";
import { useMemo } from "react";

export function AgentProvider() {
  const agent = useMemo(() => Agent.createAgent(), []);
  return <div>{String(agent)}</div>;
}

export function useBridge() {
  return Agent.createAgent({ allow(step) { return !step.confirm; } });
}
`,
    });

    const json = await indexJson(fixture.rootDir);
    const agents = (json.bridge as { agents: Json[] }).agents;

    expect(
      pick(agents, [
        "allow",
        "binding",
        "line",
        "options",
        "optionKeys",
        "scope",
      ])
    ).toEqual([
      {
        allow: { kind: "inline", line: 6 },
        binding: "agent",
        line: 5,
        optionKeys: ["allow", "timeout"],
        options: "object",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: { kind: "local", line: 16, name: "checkStep" },
        binding: "local",
        line: 10,
        optionKeys: ["allow"],
        options: "object",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: {
          exportName: "askThePerson",
          kind: "imported",
          name: "askThePerson",
          specifier: "./ask",
        },
        binding: "imported",
        line: 11,
        optionKeys: ["allow"],
        options: "object",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: { expression: "policies.allow", kind: "unresolved" },
        binding: "member",
        line: 12,
        optionKeys: ["allow"],
        options: "object",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: { kind: "absent" },
        binding: "bare",
        line: 13,
        optionKeys: null,
        options: "absent",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: { kind: "absent" },
        binding: "fromOptions",
        line: 14,
        optionKeys: null,
        options: "other",
        scope: { hookCall: null, kind: "module", owner: null },
      },
      {
        allow: { kind: "absent" },
        binding: null,
        line: 5,
        optionKeys: null,
        options: "absent",
        scope: {
          hookCall: "useMemo",
          kind: "component",
          owner: "AgentProvider",
        },
      },
      {
        allow: { kind: "inline", line: 10 },
        binding: null,
        line: 10,
        optionKeys: ["allow"],
        options: "object",
        scope: { hookCall: null, kind: "hook", owner: "useBridge" },
      },
    ]);
    expect(pick(agents, ["exportNames", "useClient"])[0]).toEqual({
      exportNames: ["agent"],
      useClient: true,
    });
    expect(pick(json.boundaries, ["line", "reason", "subject"])).toEqual([
      {
        line: 12,
        reason: "unresolvable-spread",
        subject: "the options of createAgent",
      },
      { line: 14, reason: "bridge-options-unresolved", subject: "createAgent" },
    ]);
  });
});

describe("getUiSdkIndex: global exposures", () => {
  it("records window and globalThis assignments with their guards", async () => {
    const fixture = await createIndexFixture({
      "src/agent.ts": `import { createAgent } from "@ui-sdk/react/agent";

const agent = createAgent();

Object.assign(window, { agent });

if (import.meta.env.DEV) {
  Object.assign(window, { agent, extra: 1 });
}

process.env.NODE_ENV !== "production" && (window.agent = agent);

export function expose(flag: boolean) {
  if (import.meta.env.PROD) return;
  globalThis["bridge"] = agent;
}

if (flag) {
  Object.assign(window, { bridge: agent });
}

window.dataLayer = [];
Object.assign(window, { agent: "not the bridge" });

export { agent };
`,
      "src/main.tsx": `import { agent as bridge } from "./agent";

if (!import.meta.env.DEV) {
  console.info("production");
} else {
  self.agent = bridge;
}
`,
    });

    const json = await indexJson(fixture.rootDir);
    const { exposures } = json.bridge as { exposures: Json[] };

    expect(
      pick(exposures, [
        "bridges",
        "file",
        "guard",
        "kind",
        "line",
        "properties",
        "target",
      ])
    ).toEqual([
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/agent.ts",
        guard: { kind: "none" },
        kind: "object-assign",
        line: 5,
        properties: ["agent"],
        target: "window",
      },
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/agent.ts",
        guard: { condition: "import.meta.env.DEV", kind: "development" },
        kind: "object-assign",
        line: 8,
        properties: ["agent", "extra"],
        target: "window",
      },
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/agent.ts",
        guard: {
          condition: 'process.env.NODE_ENV !== "production"',
          kind: "development",
        },
        kind: "assignment",
        line: 11,
        properties: ["agent"],
        target: "window",
      },
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/agent.ts",
        guard: { condition: "import.meta.env.PROD", kind: "development" },
        kind: "assignment",
        line: 15,
        properties: ["bridge"],
        target: "globalThis",
      },
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/agent.ts",
        guard: { condition: "flag", kind: "condition" },
        kind: "object-assign",
        line: 19,
        properties: ["bridge"],
        target: "window",
      },
      {
        bridges: [],
        file: "src/agent.ts",
        guard: { kind: "none" },
        kind: "object-assign",
        line: 23,
        properties: ["agent"],
        target: "window",
      },
      {
        bridges: ["src/agent.ts:3:15"],
        file: "src/main.tsx",
        guard: { condition: "!import.meta.env.DEV", kind: "development" },
        kind: "assignment",
        line: 6,
        properties: ["agent"],
        target: "self",
      },
    ]);
  });
});

describe("getUiSdkIndex: registerTools and agentTools", () => {
  it("records allow, scope and how the unregister function is used", async () => {
    const fixture = await createIndexFixture({
      "src/agent.ts": `import { createAgent, registerTools } from "@ui-sdk/react/agent";

export const agent = createAgent();

const unregister = registerTools(agent, {
  allow: (step) => step.action !== "press" || confirm(\`Press \${step.args[0]}?\`),
});

if (import.meta.hot) {
  import.meta.hot.dispose(unregister);
}
`,
      "src/tools.tsx": `import { registerTools } from "@ui-sdk/react/agent";
import { useEffect } from "react";
import { agent } from "./agent";

export function Tools() {
  useEffect(() => {
    const stop = registerTools(agent, { allow: () => true });
    return () => stop();
  }, []);
  useEffect(() => registerTools(agent), []);
  registerTools(agent, { allow: () => true });
  return null;
}
`,
    });

    const json = await indexJson(fixture.rootDir);
    const { registrations } = json.bridge as { registrations: Json[] };

    expect(
      pick(registrations, [
        "agent",
        "allow",
        "file",
        "options",
        "scope",
        "unregister",
      ])
    ).toEqual([
      {
        agent: { bridge: "src/agent.ts:3:22", expression: "agent" },
        allow: { kind: "inline", line: 6 },
        file: "src/agent.ts",
        options: "object",
        scope: { hookCall: null, kind: "module", owner: null },
        unregister: {
          binding: "unregister",
          kept: true,
          uses: ["hot-dispose"],
        },
      },
      {
        agent: { bridge: "src/agent.ts:3:22", expression: "agent" },
        allow: { kind: "inline", line: 7 },
        file: "src/tools.tsx",
        options: "object",
        scope: { hookCall: "useEffect", kind: "component", owner: "Tools" },
        unregister: { binding: "stop", kept: true, uses: ["effect-cleanup"] },
      },
      {
        agent: { bridge: "src/agent.ts:3:22", expression: "agent" },
        allow: { kind: "absent" },
        file: "src/tools.tsx",
        options: "absent",
        scope: { hookCall: "useEffect", kind: "component", owner: "Tools" },
        unregister: { binding: null, kept: true, uses: ["effect-cleanup"] },
      },
      {
        agent: { bridge: "src/agent.ts:3:22", expression: "agent" },
        allow: { kind: "inline", line: 11 },
        file: "src/tools.tsx",
        options: "object",
        scope: { hookCall: null, kind: "component", owner: "Tools" },
        unregister: { binding: null, kept: false, uses: [] },
      },
    ]);
  });

  it("records agentTools uses", async () => {
    const fixture = await createIndexFixture({
      "app/api/chat/route.ts": `import { agentTools } from "@ui-sdk/react/agent";
import * as Agent from "@ui-sdk/react/agent";

const tools = Object.fromEntries(
  agentTools.map(({ name, description }) => [name, { description }])
);
const all = [...agentTools];
const config = { tools: Agent.agentTools };
register(agentTools);

export { all, config, tools };
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(
      pick((json.bridge as { toolsUses: Json[] }).toolsUses, ["line", "usage"])
    ).toEqual([
      { line: 5, usage: "member" },
      { line: 7, usage: "spread" },
      { line: 8, usage: "reference" },
      { line: 9, usage: "argument" },
    ]);
  });

  it("lists every scanned importer of a bridge module", async () => {
    const fixture = await createIndexFixture({
      "app/agent.ts": `"use client";
import { createAgent } from "@ui-sdk/react/agent";
export const agent = createAgent();
`,
      "app/dev-agent.ts": `import { agent } from "./agent";
Object.assign(window, { agent });
`,
      "app/layout.tsx": `"use client";
import "./agent";

if (process.env.NODE_ENV === "development") {
  void import("./dev-agent");
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`,
      "app/page.tsx": `import type { agent } from "./agent";
export default function Page() { return null; }
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect((json.bridge as { modules: Json[] }).modules).toEqual([
      {
        file: "app/agent.ts",
        importers: [
          {
            column: 1,
            file: "app/dev-agent.ts",
            guard: null,
            kind: "static",
            line: 1,
            useClient: false,
          },
          {
            column: 1,
            file: "app/layout.tsx",
            guard: null,
            kind: "static",
            line: 2,
            useClient: true,
          },
        ],
        useClient: true,
      },
      {
        file: "app/dev-agent.ts",
        importers: [
          {
            column: 8,
            file: "app/layout.tsx",
            guard: {
              condition: 'process.env.NODE_ENV === "development"',
              kind: "development",
            },
            kind: "dynamic",
            line: 5,
            useClient: true,
          },
        ],
        useClient: false,
      },
    ]);
  });
});

describe("getUiSdkIndex: marks", () => {
  it("records every data-agent-* attribute with its value kind", async () => {
    const fixture = await createIndexFixture({
      "index.html": `<!doctype html>
<html lang="en">
  <body>
    <section data-agent-hidden>
      <div id="root" data-agent-secret="true"></div>
    </section>
  </body>
</html>
`,
      "src/app.tsx": `import { AlertDialog, AlertDialogClose } from "@ui-sdk/react/alert-dialog";
import { Field } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";

export function App({ hide, name }: { hide: boolean; name: string }) {
  return (
    <form data-agent-confirm="Sends the form">
      <AlertDialog>
        <AlertDialogClose value="confirm" data-agent-confirm={\`Deletes \${name}\`}>Delete</AlertDialogClose>
      </AlertDialog>
      <Field data-agent-secret>
        <Input data-agent-hidden={false} />
      </Field>
      <div data-agent-hidden={hide ? "" : undefined} data-agent-confim="typo" />
      <div {...(hide ? { "data-agent-hidden": "" } : {})} data-agent-secret={name} />
    </form>
  );
}
`,
    });

    const index = await indexProject(fixture.rootDir);
    const json = await indexJson(fixture.rootDir);

    expect(
      pick(json.marks, [
        "conditional",
        "file",
        "known",
        "line",
        "name",
        "tagName",
        "value",
        "via",
      ])
    ).toEqual([
      {
        conditional: false,
        file: "index.html",
        known: true,
        line: 4,
        name: "data-agent-hidden",
        tagName: null,
        value: { kind: "attribute-only" },
        via: "html",
      },
      {
        conditional: false,
        file: "index.html",
        known: true,
        line: 5,
        name: "data-agent-secret",
        tagName: null,
        value: { kind: "static", value: "true" },
        via: "html",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 7,
        name: "data-agent-confirm",
        tagName: "form",
        value: { kind: "static", value: "Sends the form" },
        via: "attribute",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 9,
        name: "data-agent-confirm",
        tagName: "AlertDialogClose",
        value: { kind: "template" },
        via: "attribute",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 11,
        name: "data-agent-secret",
        tagName: "Field",
        value: { kind: "attribute-only" },
        via: "attribute",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 12,
        name: "data-agent-hidden",
        tagName: "Input",
        value: { kind: "static", value: false },
        via: "attribute",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 14,
        name: "data-agent-hidden",
        tagName: "div",
        value: { branches: ["", null], kind: "conditional" },
        via: "attribute",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: false,
        line: 14,
        name: "data-agent-confim",
        tagName: "div",
        value: { kind: "static", value: "typo" },
        via: "attribute",
      },
      {
        conditional: true,
        file: "src/app.tsx",
        known: true,
        line: 15,
        name: "data-agent-hidden",
        tagName: "div",
        value: { kind: "static", value: "" },
        via: "spread",
      },
      {
        conditional: false,
        file: "src/app.tsx",
        known: true,
        line: 15,
        name: "data-agent-secret",
        tagName: "div",
        value: { kind: "expression" },
        via: "attribute",
      },
    ]);
    const input = index.partInstances.find(
      (instance) => instance.part === "Input"
    );
    expect(input?.ancestorMarks).toEqual([
      "data-agent-confirm",
      "data-agent-secret",
    ]);
    expect(index.marks[3]?.partInstance).toBe(
      index.partInstances.find(
        (instance) => instance.part === "AlertDialogClose"
      )?.id
    );
  });
});

describe("getUiSdkIndex: native controls", () => {
  it("indexes controls in UI SDK files and the files they render", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": `import { Button } from "@ui-sdk/react/button";
import { Dialog, DialogContent } from "@ui-sdk/react/dialog";
import { Panel } from "./panel";

export function App() {
  return (
    <main>
      <Button render={<button type="submit" />}>Save</Button>
      <Dialog>
        <DialogContent>
          <input type="hidden" name="token" />
          <a>not a link</a>
          <a href="/docs">Docs</a>
        </DialogContent>
      </Dialog>
      <Panel />
    </main>
  );
}
`,
      "src/orphan.tsx": `export function Orphan() {
  return <button type="button">Not mounted by UI SDK</button>;
}
`,
      "src/panel.tsx": `export function Panel(props: object) {
  return (
    <section data-agent-hidden>
      <textarea {...props} />
      <select name="size" />
    </section>
  );
}
`,
    });

    const index = await indexProject(fixture.rootDir);
    const dialogContent = index.partInstances.find(
      (instance) => instance.part === "DialogContent"
    );
    const button = index.partInstances.find(
      (instance) => instance.part === "Button"
    );

    expect(
      index.nativeControls.map(
        ({
          ancestorMarks,
          file,
          insidePart,
          origin,
          renderOf,
          spreads,
          tag,
        }) => ({
          ancestorMarks,
          file,
          insidePart,
          origin,
          renderOf,
          spreads: spreads.map((spread) => spread.keys),
          tag,
        })
      )
    ).toEqual([
      {
        ancestorMarks: [],
        file: "src/app.tsx",
        insidePart: null,
        origin: "imports-ui-sdk",
        renderOf: button?.id,
        spreads: [],
        tag: "button",
      },
      {
        ancestorMarks: [],
        file: "src/app.tsx",
        insidePart: dialogContent?.id,
        origin: "imports-ui-sdk",
        renderOf: null,
        spreads: [],
        tag: "input",
      },
      {
        ancestorMarks: [],
        file: "src/app.tsx",
        insidePart: dialogContent?.id,
        origin: "imports-ui-sdk",
        renderOf: null,
        spreads: [],
        tag: "a",
      },
      {
        ancestorMarks: ["data-agent-hidden"],
        file: "src/panel.tsx",
        insidePart: null,
        origin: "rendered",
        renderOf: null,
        spreads: [null],
        tag: "textarea",
      },
      {
        ancestorMarks: ["data-agent-hidden"],
        file: "src/panel.tsx",
        insidePart: null,
        origin: "rendered",
        renderOf: null,
        spreads: [],
        tag: "select",
      },
    ]);
    expect(index.nativeControls[1]?.attributes).toMatchObject([
      { name: "type", value: { kind: "static", value: "hidden" } },
      { name: "name", value: { kind: "static", value: "token" } },
    ]);
  });
});

describe("getUiSdkIndex: role elements and router links", () => {
  it("indexes hand-rolled roles anywhere and links next to UI SDK parts", async () => {
    const fixture = await createIndexFixture({
      "app/page.tsx": `import Link from "next/link";
import { Button } from "@ui-sdk/react/button";
import { NavLink } from "react-router";

export default function Page() {
  return (
    <nav>
      <Link href="/settings">Settings</Link>
      <Button render={<Link href="/billing" />}>Billing</Button>
      <NavLink to="/team">Team</NavLink>
      <div role="listbox" />
    </nav>
  );
}
`,
      "lib/menu.tsx": `export const Menu = ({ kind }: { kind: string }) => (
  <ul role={kind}>
    <li role="menuitem">One</li>
    <Item role="option" />
  </ul>
);
`,
    });

    const index = await indexProject(fixture.rootDir);
    const button = index.partInstances.find(
      (instance) => instance.part === "Button"
    );

    expect(
      index.routerLinks.map(
        ({ line, origin, renderOf, specifier, tagName }) => ({
          line,
          origin,
          renderOf,
          specifier,
          tagName,
        })
      )
    ).toEqual([
      {
        line: 8,
        origin: "imports-ui-sdk",
        renderOf: null,
        specifier: "next/link",
        tagName: "Link",
      },
      {
        line: 9,
        origin: "imports-ui-sdk",
        renderOf: button?.id,
        specifier: "next/link",
        tagName: "Link",
      },
      {
        line: 10,
        origin: "imports-ui-sdk",
        renderOf: null,
        specifier: "react-router",
        tagName: "NavLink",
      },
    ]);
    expect(
      index.roleElements.map(({ file, line, role, tagName }) => ({
        file,
        line,
        role,
        tagName,
      }))
    ).toEqual([
      {
        file: "app/page.tsx",
        line: 11,
        role: { kind: "static", value: "listbox" },
        tagName: "div",
      },
      {
        file: "lib/menu.tsx",
        line: 2,
        role: { expression: "identifier", kind: "dynamic" },
        tagName: "ul",
      },
      {
        file: "lib/menu.tsx",
        line: 3,
        role: { kind: "static", value: "menuitem" },
        tagName: "li",
      },
    ]);
  });
});
