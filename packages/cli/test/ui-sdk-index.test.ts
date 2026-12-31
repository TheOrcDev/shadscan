import { realpath } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverProject } from "../src/discovery";
import { getUiSdkIndex } from "../src/ui-sdk/index";
import { toProjectPath } from "../src/ui-sdk/project-index/paths";
import { serializeUiSdkIndex } from "../src/ui-sdk/project-index/serialize";
import {
  cleanupIndexFixtures,
  createIndexFixture,
  createPlainFixture,
  indexJson,
  indexProject,
} from "./ui-sdk-index-fixture";

const SETTINGS_PAGE = `import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle as Title,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Toggle } from "@ui-sdk/react/toggle";

export function Settings({ fieldProps }: { fieldProps: object }) {
  return (
    <main>
      <Field>
        <FieldLabel>Name</FieldLabel>
        <Input name="name" {...fieldProps} />
      </Field>
      <Toggle aria-label="Mute">
        {(state) => (state.pressed ? "Mute on" : "Mute off")}
      </Toggle>
      <Dialog>
        <DialogTrigger render={<a href="/delete" />}>Delete</DialogTrigger>
        <DialogContent keepMounted>
          <Title>Delete project</Title>
          <DialogClose render={(props) => <button {...props} />}>Close</DialogClose>
          <Button disabled={false} size={2}>Confirm</Button>
        </DialogContent>
      </Dialog>
    </main>
  );
}
`;

afterEach(cleanupIndexFixtures);

describe("getUiSdkIndex: projects without UI SDK", () => {
  it("returns an empty index for a plain React app", async () => {
    const fixture = await createPlainFixture({
      "src/app.tsx": `export function App() {
  return <button type="button" data-agent-confirm="Deletes">Delete</button>;
}
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json).toEqual({
      boundaries: [],
      bridge: {
        agents: [],
        exposures: [],
        modules: [],
        registrations: [],
        toolsUses: [],
      },
      detection: { declared: false, imported: false, reactImported: false },
      files: [],
      imports: [],
      localPartModules: [],
      marks: [],
      nativeControls: [],
      partInstances: [],
      partsMaps: [],
      primitives: [],
      roleElements: [],
      routerLinks: [],
    });
  });

  it("builds once per project and filesystem root", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": SETTINGS_PAGE,
    });
    const project = await discoverProject(fixture.rootDir, {
      filesystemRoot: fixture.rootDir,
    });

    const first = getUiSdkIndex(project, fixture.rootDir);
    const second = getUiSdkIndex(project, `${fixture.rootDir}${path.sep}`);

    expect(second).toBe(first);
    expect((await first).resolveLocalPartModule("./x", "src/app.tsx")).toBe(
      null
    );
  });

  it("indexes a package that imports UI SDK without declaring it", async () => {
    const fixture = await createPlainFixture({
      "src/app.tsx": `import { Button } from "@ui-sdk/react/button";
export const App = () => <Button>Save</Button>;
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json.detection).toEqual({
      declared: false,
      imported: true,
      reactImported: true,
    });
    expect(json.partInstances).toHaveLength(1);
  });
});

describe("getUiSdkIndex: imports", () => {
  it("records named, default, namespace, re-exported and dynamic imports", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": `import type { AgentStep } from "@ui-sdk/react/agent";
import "@ui-sdk/core/layer.css";
import * as Tabs from "@ui-sdk/react/tabs";
import Menu from "@ui-sdk/react/menu";
import { Button as UiButton } from "@ui-sdk/react";
import { thing } from "@ui-sdk/core/internal/thing";

export { Select } from "@ui-sdk/react/select";
export * from "@ui-sdk/react/tooltip";

if (import.meta.env.DEV) {
  void import("@ui-sdk/react/agent");
}

export const App = (_step: AgentStep) => <UiButton>{String(thing)}{Tabs.Tabs}{Menu}</UiButton>;
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json.imports).toEqual([
      {
        column: 15,
        componentEntry: false,
        exportName: "AgentStep",
        file: "src/app.tsx",
        guard: null,
        kind: "named",
        line: 1,
        localName: "AgentStep",
        packageName: "@ui-sdk/react",
        publicEntry: true,
        specifier: "@ui-sdk/react/agent",
        typeOnly: true,
      },
      expect.objectContaining({
        kind: "side-effect",
        line: 2,
        publicEntry: true,
        specifier: "@ui-sdk/core/layer.css",
      }),
      expect.objectContaining({
        componentEntry: true,
        exportName: null,
        kind: "namespace",
        localName: "Tabs",
        specifier: "@ui-sdk/react/tabs",
      }),
      expect.objectContaining({
        exportName: "default",
        kind: "default",
        localName: "Menu",
        specifier: "@ui-sdk/react/menu",
      }),
      expect.objectContaining({
        componentEntry: false,
        exportName: "Button",
        localName: "UiButton",
        publicEntry: false,
        specifier: "@ui-sdk/react",
      }),
      expect.objectContaining({
        packageName: "@ui-sdk/core",
        publicEntry: false,
        specifier: "@ui-sdk/core/internal/thing",
      }),
      expect.objectContaining({
        exportName: "Select",
        kind: "export-named",
        localName: "Select",
        specifier: "@ui-sdk/react/select",
      }),
      expect.objectContaining({
        kind: "export-all",
        specifier: "@ui-sdk/react/tooltip",
      }),
      expect.objectContaining({
        guard: { condition: "import.meta.env.DEV", kind: "development" },
        kind: "dynamic",
        line: 12,
        specifier: "@ui-sdk/react/agent",
      }),
    ]);
    expect(json.files).toEqual(["src/app.tsx"]);
  });
});

describe("getUiSdkIndex: part instances", () => {
  it("records direct imports with attributes, spreads, ancestors, render and children", async () => {
    const fixture = await createIndexFixture({ "src/app.tsx": SETTINGS_PAGE });

    const index = await indexProject(fixture.rootDir);
    const json = await indexJson(fixture.rootDir);
    const byPart = new Map(
      index.partInstances.map((instance) => [instance.part, instance])
    );

    expect(index.partInstances.map((instance) => instance.part)).toEqual([
      "Field",
      "FieldLabel",
      "Input",
      "Toggle",
      "Dialog",
      "DialogTrigger",
      "DialogContent",
      "DialogTitle",
      "DialogClose",
      "Button",
    ]);
    expect(byPart.get("Input")).toMatchObject({
      ancestors: [{ entry: "@ui-sdk/react/field", part: "Field" }],
      attributes: [
        { name: "name", position: 0, value: { kind: "static", value: "name" } },
      ],
      entry: "@ui-sdk/react/input",
      file: "src/app.tsx",
      line: 18,
      resolution: "entry-import",
      spreads: [{ conditional: false, keys: null, position: 1 }],
    });
    expect(byPart.get("Toggle")).toMatchObject({
      childrenFunction: true,
      render: { kind: "absent" },
    });
    expect(byPart.get("DialogTrigger")?.render).toEqual({
      kind: "element",
      tagName: "a",
    });
    expect(byPart.get("DialogClose")?.render).toEqual({ kind: "function" });
    expect(byPart.get("DialogTitle")).toMatchObject({
      ancestors: [
        { part: "DialogContent" },
        { entry: "@ui-sdk/react/dialog", part: "Dialog", partsMap: null },
      ],
      tagName: "Title",
    });
    expect(byPart.get("Button")?.attributes).toMatchObject([
      { name: "disabled", value: { kind: "static", value: false } },
      { name: "size", value: { kind: "static", value: 2 } },
    ]);
    expect(byPart.get("DialogContent")?.attributes).toMatchObject([
      { name: "keepMounted", value: { kind: "static", value: true } },
    ]);
    expect(json.boundaries).toEqual([
      expect.objectContaining({
        file: "src/app.tsx",
        line: 18,
        reason: "unresolvable-spread",
        subject: "<Input>",
      }),
    ]);
  });

  it("resolves namespace, default and aliased part tags", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": `import * as Dialog from "@ui-sdk/react/dialog";
import DatePicker from "@ui-sdk/react/date-picker";
import { Button } from "@ui-sdk/react/button";

const Action = Button;
const Title = Dialog.DialogTitle;

export function App() {
  return (
    <Dialog.Dialog>
      <Dialog.DialogContent>
        <Title>Pick a date</Title>
        <DatePicker.CalendarDay />
        <Action>Save</Action>
      </Dialog.DialogContent>
    </Dialog.Dialog>
  );
}
`,
    });

    const index = await indexProject(fixture.rootDir);

    expect(
      index.partInstances.map(({ entry, part, resolution, tagName }) => ({
        entry,
        part,
        resolution,
        tagName,
      }))
    ).toEqual([
      {
        entry: "@ui-sdk/react/dialog",
        part: "Dialog",
        resolution: "entry-namespace",
        tagName: "Dialog.Dialog",
      },
      {
        entry: "@ui-sdk/react/dialog",
        part: "DialogContent",
        resolution: "entry-namespace",
        tagName: "Dialog.DialogContent",
      },
      {
        entry: "@ui-sdk/react/dialog",
        part: "DialogTitle",
        resolution: "alias",
        tagName: "Title",
      },
      {
        entry: "@ui-sdk/react/date-picker",
        part: "CalendarDay",
        resolution: "entry-namespace",
        tagName: "DatePicker.CalendarDay",
      },
      {
        entry: "@ui-sdk/react/button",
        part: "Button",
        resolution: "alias",
        tagName: "Action",
      },
    ]);
    expect(index.boundaries).toEqual([]);
  });

  it("records computed and unknown part names as boundaries", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": `import * as Dialog from "@ui-sdk/react/dialog";
import { DialogClose, DialogTitle, DialogNothing } from "@ui-sdk/react/dialog";

const Heading = Math.random() > 0.5 ? DialogTitle : DialogClose;
const Picked = Dialog[String(Date.now())];

export function App() {
  return (
    <>
      <Heading />
      <Picked />
      <Dialog.Missing />
      <DialogNothing />
    </>
  );
}
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json.partInstances).toEqual([]);
    expect(json.boundaries).toEqual([
      expect.objectContaining({
        line: 10,
        reason: "computed-part-name",
        subject: "<Heading>",
      }),
      expect.objectContaining({
        line: 11,
        reason: "computed-part-name",
        subject: "<Picked>",
      }),
      expect.objectContaining({
        line: 12,
        message:
          "<Dialog.Missing> isn't a part the UI SDK manifest lists for its entry.",
        reason: "unknown-part",
      }),
      expect.objectContaining({
        line: 13,
        reason: "unknown-part",
        subject: "<DialogNothing>",
      }),
    ]);
  });

  it("reads spread keys from literal and conditional spreads", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": `import { Button } from "@ui-sdk/react/button";

export function App({ busy }: { busy: boolean }) {
  return (
    <Button
      {...{ "aria-label": "Save" }}
      {...(busy ? { "aria-busy": true } : {})}
      {...(busy && { disabled: true })}
    >
      Save
    </Button>
  );
}
`,
    });

    const index = await indexProject(fixture.rootDir);

    expect(
      index.partInstances[0]?.spreads.map(
        ({ conditional, keys, position }) => ({
          conditional,
          keys,
          position,
        })
      )
    ).toEqual([
      { conditional: false, keys: ["aria-label"], position: 0 },
      { conditional: true, keys: ["aria-busy"], position: 1 },
      { conditional: true, keys: ["disabled"], position: 2 },
    ]);
    expect(index.boundaries).toEqual([]);
  });
});

describe("getUiSdkIndex: determinism", () => {
  it("writes POSIX paths relative to the project on every platform", () => {
    expect(
      toProjectPath(
        "C:\\work\\app",
        "C:\\work\\app\\src\\components\\ui\\rating.tsx",
        path.win32
      )
    ).toBe("src/components/ui/rating.tsx");
    expect(
      toProjectPath(
        "/work/app",
        "/work/app/src/components/ui/rating.tsx",
        path.posix
      )
    ).toBe("src/components/ui/rating.tsx");
  });

  it("serializes byte-equal across runs and root path styles", async () => {
    const fixture = await createIndexFixture({
      "src/app.tsx": SETTINGS_PAGE,
      "src/agent.ts": `import { createAgent } from "@ui-sdk/react/agent";
const agent = createAgent({ allow: (step) => (step.confirm ? false : true) });
if (import.meta.env.DEV) {
  Object.assign(window, { agent });
}
export { agent };
`,
      "src/components/ui/rating.tsx": `"use client";
import { createParts } from "@ui-sdk/react/primitive";
import { rating } from "../../lib/rating";
export const { Root: RatingRoot, Star: RatingStar } = createParts(rating, {
  root: "div",
  star: "button",
});
`,
      "src/lib/rating.ts": `import { definePrimitive } from "@ui-sdk/core";
export const rating = definePrimitive({
  name: "rating",
  state: () => ({ value: 0 }),
  api: (context) => ({ rate: (value: number) => context.store.set({ value }) }),
  slots: (slot) => ({
    root: slot({ role: "radiogroup" }),
    star: slot({ role: "radio", focus: "roving", press: ({ api, key }) => api.rate(Number(key)) }),
  }),
  agent: { actions: ["rate"] },
});
`,
      "src/page.tsx": `import { RatingRoot, RatingStar } from "./components/ui/rating";
export const Page = () => (
  <RatingRoot aria-label="Rating" data-agent-secret="">
    <RatingStar value="1" />
    <input type="hidden" name="token" />
  </RatingRoot>
);
`,
    });
    const canonicalRoot = await realpath(fixture.rootDir);

    const first = serializeUiSdkIndex(await indexProject(fixture.rootDir));
    const second = serializeUiSdkIndex(await indexProject(canonicalRoot));
    const third = serializeUiSdkIndex(
      await indexProject(`${canonicalRoot}${path.sep}`, canonicalRoot)
    );

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(first).not.toContain(fixture.rootDir);
    expect(first).not.toContain(canonicalRoot);
    expect(first).not.toContain("\\\\");
    expect(first).not.toContain('"ast"');
    expect(first).not.toContain('"pos"');
    // Every section of the index is exercised by this fixture.
    const json = JSON.parse(first);
    for (const key of [
      "imports",
      "localPartModules",
      "marks",
      "nativeControls",
      "partInstances",
      "partsMaps",
      "primitives",
    ]) {
      expect(json[key].length, key).toBeGreaterThan(0);
    }
    expect(json.bridge.agents).toHaveLength(1);
    expect(json.bridge.exposures).toHaveLength(1);
  });
});
