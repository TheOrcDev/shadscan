import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { matchComponentModule } from "../src/component-library/matcher";
import { toPartName } from "../src/ui-sdk/project-index/parts-maps";
import {
  cleanupIndexFixtures,
  createIndexFixture,
  indexJson,
  indexProject,
} from "./ui-sdk-index-fixture";

/** `rating.ts` from the docs' Compose Behaviors "Complete Primitive". */
const DOCS_RATING = `import {
  createChange,
  createRovingFocus,
  definePrimitive,
  type ChangeDetails,
} from "@ui-sdk/core"

type RatingOptions = {
  value?: number
  defaultValue?: number
  onValueChange?: (
    value: number,
    details: ChangeDetails<"item-press" | "list-navigation">
  ) => void
}

const rating = definePrimitive({
  name: "rating",
  options: {
    value: "number",
    defaultValue: "number",
    onValueChange: "callback",
  },
  controlled: ["value"],
  state: (options: RatingOptions) => ({
    value: options.value ?? options.defaultValue ?? 0,
    focused: null as string | null,
  }),
  sync: (options) =>
    options.value === undefined ? {} : { value: options.value },
  api: (context) => {
    const change = createChange(context)
    const roving = createRovingFocus(context, {
      slot: "star",
      key: "focused",
      remember: false,
      preferred: (star) => Number(star.key) === context.store.get().value,
      claims: (state, star) =>
        state.value ? Number(star.key) === state.value : star.key === "1",
      orientation: () => "both",
      loop: () => true,
    })

    return {
      roving,
      rate: (value: number, event?: Event) =>
        change("value", value, { reason: "item-press", event }),
      keydown(event: KeyboardEvent, el: HTMLElement) {
        const moved = roving.keydown(event, el)
        if (moved) {
          change("value", Number(moved.key), {
            reason: "list-navigation",
            event,
          })
        }
      },
    }
  },
  slots: (slot) => ({
    root: slot({
      attrs: () => ({ role: "radiogroup" }),
    }),
    star: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (state, part) => ({
        type: "button",
        role: "radio",
        "aria-checked": String(Number(part.key) === state.value),
        tabindex: part.api.roving.tabIndex(state, part),
        "data-filled": Number(part.key) <= state.value ? "" : undefined,
      }),
      press: ({ api, key }, event) => api.rate(Number(key), event),
      on: {
        keydown: (event, { el, api }) => {
          if (el) {
            api.keydown(event, el)
          }
        },
      },
      bind: (el, part) => part.api.roving.bind(el, part),
    }),
  }),
})

export { rating, type RatingOptions }
`;

/** The docs' `rating-parts.ts`, from Rendering Primitives. */
const DOCS_RATING_PARTS = `"use client"

import { createParts } from "@ui-sdk/react/primitive"
import { rating } from "./rating"

const { Root: RatingRoot, Star: RatingStar } = createParts(rating, {
  root: "div",
  star: "button",
})

export { RatingRoot, RatingStar }
`;

/** The docs' `rating-react.tsx` wrapper, from Rendering Primitives. */
const DOCS_RATING_REACT = `"use client"

import { createParts, type PartProps } from "@ui-sdk/react/primitive"
import { rating, type RatingOptions } from "./rating"

const parts = createParts(rating, { root: "div", star: "button" })

function Rating({
  max = 5,
  starLabel = (star) => \`\${star} \${star === 1 ? "star" : "stars"}\`,
  ...props
}: RatingOptions & {
  max?: number
  starLabel?: (star: number) => string
} & Omit<PartProps<"div">, "defaultValue">) {
  return (
    <parts.Root {...props}>
      {Array.from({ length: max }, (_, index) => index + 1).map((star) => (
        <parts.Star
          key={star}
          value={String(star)}
          aria-label={starLabel(star)}
        >
          ★
        </parts.Star>
      ))}
    </parts.Root>
  )
}

export { Rating }
`;

const DOCS_RATING_EXAMPLE = `"use client"

import { RatingRoot, RatingStar } from "./rating-parts"

function Example() {
  return (
    <RatingRoot defaultValue={4} aria-label="Rating" className="flex gap-1">
      {Array.from({ length: 5 }, (_, index) => index + 1).map((star) => (
        <RatingStar
          key={star}
          value={String(star)}
          aria-label={\`\${star} \${star === 1 ? "star" : "stars"}\`}
          className="opacity-40 data-filled:opacity-100"
        >
          ★
        </RatingStar>
      ))}
    </RatingRoot>
  )
}

export { Example }
`;

/** The docs' agent-key rating, from The Agent Key. */
const DOCS_AGENT_RATING = `import { createChange, definePrimitive } from "@ui-sdk/core"

const rating = definePrimitive({
  name: "rating",
  options: { defaultValue: "number" },
  state: (options: { defaultValue?: number }) => ({
    value: options.defaultValue ?? 0,
  }),
  api: (context) => {
    const change = createChange(context)
    return {
      rate: (value: number, event?: Event) =>
        change("value", value, { reason: "item-press", event }),
    }
  },
  slots: (slot) => ({
    root: slot({ attrs: () => ({ role: "group" }) }),
  }),
  agent: { actions: ["rate"] },
})

export { rating }
`;

/** `lib/mute-button.ts` from the docs' Build a Component. */
const DOCS_MUTE_BUTTON = `import { definePrimitive } from "@ui-sdk/core"

const muteButton = definePrimitive({
  name: "mute-button",
  state: () => ({ muted: false }),
  api: (context) => ({
    toggle: () => context.store.set({ muted: !context.store.get().muted }),
  }),
  slots: (slot) => ({
    root: slot({
      attrs: (state) => ({
        type: "button",
        "aria-pressed": String(state.muted),
      }),
      press: ({ api }) => api.toggle(),
    }),
  }),
})

export { muteButton }
`;

const DOCS_MUTE_BUTTON_PARTS = `"use client"

import { createParts } from "@ui-sdk/react/primitive"
import { muteButton } from "@/lib/mute-button"

const { Root: MuteButton } = createParts(muteButton, { root: "button" })

export { MuteButton }
`;

const MUTE_PAGE = `import { MuteButton } from "@/components/ui/mute-button"

export default function Page() {
  return <MuteButton>Mute</MuteButton>
}
`;

afterEach(cleanupIndexFixtures);

describe("getUiSdkIndex: the docs' rating", () => {
  it("reads the complete rating primitive", async () => {
    const fixture = await createIndexFixture({ "src/rating.ts": DOCS_RATING });

    const [primitive] = (await indexJson(fixture.rootDir))
      .primitives as never[];

    expect(primitive).toEqual({
      agent: null,
      api: {
        hasSpread: false,
        kind: "object",
        members: [
          { kind: "value", name: "roving" },
          { kind: "function", name: "rate" },
          { kind: "function", name: "keydown" },
        ],
      },
      binding: "rating",
      column: 16,
      controlled: { kind: "static", values: ["value"] },
      exportNames: ["rating"],
      file: "src/rating.ts",
      id: "src/rating.ts:17:16",
      keyOrder: [
        "name",
        "options",
        "controlled",
        "state",
        "sync",
        "api",
        "slots",
      ],
      line: 17,
      live: { kind: "absent" },
      name: { kind: "static", value: "rating" },
      optionKeys: ["value", "defaultValue", "onValueChange"],
      slots: [
        {
          fields: ["attrs"],
          focus: { kind: "absent" },
          keys: { kind: "absent" },
          line: 60,
          name: "root",
          on: [],
          onKeydown: false,
          press: { kind: "absent" },
          resolved: true,
          role: { kind: "absent" },
          roles: { kind: "absent" },
        },
        {
          fields: ["props", "attrs", "press", "on", "bind"],
          focus: { kind: "absent" },
          keys: { kind: "absent" },
          line: 63,
          name: "star",
          on: ["keydown"],
          onKeydown: true,
          press: { kind: "function" },
          resolved: true,
          role: { kind: "absent" },
          roles: { kind: "absent" },
        },
      ],
      stateKeys: ["value", "focused"],
      sync: true,
    });
  });

  it("keeps the AST of attrs, bind and the api for primitive rules", async () => {
    const fixture = await createIndexFixture({ "src/rating.ts": DOCS_RATING });

    const [primitive] = (await indexProject(fixture.rootDir)).primitives;
    const star = primitive?.slots?.[1];

    expect(star?.ast.attrs?.getText()).toContain('role: "radio"');
    expect(star?.ast.bind?.getText()).toBe(
      "(el, part) => part.api.roving.bind(el, part)"
    );
    expect(star?.ast.present).toBeNull();
    expect(primitive?.ast.api?.getText()).toContain("createRovingFocus");
  });

  it("reads the agent key and its order relative to api and slots", async () => {
    const fixture = await createIndexFixture({
      "src/rating.ts": DOCS_AGENT_RATING,
      "src/early.ts": `import { definePrimitive } from "@ui-sdk/core";
export const early = definePrimitive({
  name: "early",
  agent: { actions: ACTIONS, closed: true },
  state: () => ({ open: false }),
  api: (context) => makeApi(context),
  slots: (slot) => ({ root: slot({}) }),
});
`,
    });

    const json = await indexJson(fixture.rootDir);
    const [early, rating] = json.primitives as {
      agent: unknown;
      api: unknown;
    }[];

    expect(rating?.agent).toEqual({
      actions: { kind: "static", values: ["rate"] },
      afterApi: true,
      afterSlots: true,
      keys: ["actions"],
      line: 19,
    });
    expect(early?.agent).toEqual({
      actions: { kind: "dynamic" },
      afterApi: false,
      afterSlots: false,
      keys: ["actions", "closed"],
      line: 4,
    });
    expect(early?.api).toEqual({ kind: "unknown" });
    expect(json.boundaries).toEqual([
      expect.objectContaining({
        file: "src/early.ts",
        line: 6,
        message:
          "The api of primitive \"early\" doesn't return an object literal, so its methods can't be read.",
        reason: "api-not-object-literal",
      }),
    ]);
  });

  it("resolves the rating's parts maps and instances across files", async () => {
    const fixture = await createIndexFixture({
      "src/example.tsx": DOCS_RATING_EXAMPLE,
      "src/rating-parts.ts": DOCS_RATING_PARTS,
      "src/rating-react.tsx": DOCS_RATING_REACT,
      "src/rating.ts": DOCS_RATING,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json.partsMaps).toEqual([
      {
        bindings: [
          { localName: "RatingRoot", part: "Root" },
          { localName: "RatingStar", part: "Star" },
        ],
        column: 48,
        exports: [
          { exportName: "RatingRoot", part: "Root" },
          { exportName: "RatingStar", part: "Star" },
        ],
        file: "src/rating-parts.ts",
        id: "src/rating-parts.ts:6:48",
        line: 6,
        objectBinding: null,
        parts: [
          { part: "Root", slot: "root", tag: "div" },
          { part: "Star", slot: "star", tag: "button" },
        ],
        primitive: { kind: "resolved", primitive: "src/rating.ts:17:16" },
      },
      expect.objectContaining({
        bindings: [],
        exports: [],
        file: "src/rating-react.tsx",
        objectBinding: "parts",
        primitive: { kind: "resolved", primitive: "src/rating.ts:17:16" },
      }),
    ]);
    expect(
      (json.partInstances as Record<string, unknown>[]).map(
        ({ file, part, partsMap, resolution, tagName }) => ({
          file,
          part,
          partsMap,
          resolution,
          tagName,
        })
      )
    ).toEqual([
      {
        file: "src/example.tsx",
        part: "Root",
        partsMap: "src/rating-parts.ts:6:48",
        resolution: "local-module",
        tagName: "RatingRoot",
      },
      {
        file: "src/example.tsx",
        part: "Star",
        partsMap: "src/rating-parts.ts:6:48",
        resolution: "local-module",
        tagName: "RatingStar",
      },
      expect.objectContaining({
        file: "src/rating-react.tsx",
        part: "Root",
        resolution: "same-file",
        tagName: "parts.Root",
      }),
      expect.objectContaining({
        file: "src/rating-react.tsx",
        part: "Star",
        resolution: "same-file",
        tagName: "parts.Star",
      }),
    ]);
    expect(json.boundaries).toEqual([
      expect.objectContaining({
        file: "src/rating-react.tsx",
        reason: "unresolvable-spread",
        subject: "<parts.Root>",
      }),
    ]);
    expect(json.localPartModules).toEqual([
      {
        file: "src/rating-parts.ts",
        parts: [
          {
            entry: null,
            exportName: "RatingRoot",
            part: "Root",
            partsMap: "src/rating-parts.ts:6:48",
          },
          {
            entry: null,
            exportName: "RatingStar",
            part: "Star",
            partsMap: "src/rating-parts.ts:6:48",
          },
        ],
      },
    ]);
  });
});

describe("getUiSdkIndex: project-local components/ui modules", () => {
  it("indexes the docs' mute button and resolves it for the component matcher", async () => {
    const fixture = await createIndexFixture({
      "app/page.tsx": MUTE_PAGE,
      "components/ui/mute-button.tsx": DOCS_MUTE_BUTTON_PARTS,
      "lib/mute-button.ts": DOCS_MUTE_BUTTON,
    });

    const index = await indexProject(fixture.rootDir);
    const localPartModules = index.resolveLocalPartModule;
    const match = matchComponentModule("@/components/ui/mute-button", {
      importerPath: "app/page.tsx",
      localPartModules,
    });

    expect(index.primitives).toMatchObject([
      {
        agent: null,
        api: {
          kind: "object",
          members: [{ kind: "function", name: "toggle" }],
        },
        file: "lib/mute-button.ts",
        name: { kind: "static", value: "mute-button" },
        stateKeys: ["muted"],
      },
    ]);
    expect(index.partInstances).toMatchObject([
      {
        file: "app/page.tsx",
        part: "Root",
        partsMap: "components/ui/mute-button.tsx:6:30",
        resolution: "local-module",
        tagName: "MuteButton",
      },
    ]);
    expect(match).toEqual({
      library: "ui-sdk",
      localModule: {
        filePath: "components/ui/mute-button.tsx",
        library: "ui-sdk",
        parts: new Map([
          [
            "MuteButton",
            { module: "components/ui/mute-button.tsx:6:30", name: "Root" },
          ],
        ]),
      },
      module: "components/ui/mute-button.tsx",
    });
    // Without the resolver, shadcn's `ui/` convention claims the module.
    expect(matchComponentModule("@/components/ui/mute-button")).toMatchObject({
      library: "shadcn",
    });
    expect(localPartModules("@/components/ui/other", "app/page.tsx")).toBe(
      null
    );
    expect(localPartModules("@ui-sdk/react/dialog", "app/page.tsx")).toBe(null);
  });

  it("follows re-exports of shipped parts and local part modules", async () => {
    const fixture = await createIndexFixture({
      "components/ui/dialog.tsx": `export { Dialog, DialogTitle as Title } from "@ui-sdk/react/dialog";
export * as Tooltip from "@ui-sdk/react/tooltip";
`,
      "components/ui/index.ts": `export * from "./rating";
export { Title as DialogHeading } from "./dialog";
`,
      "components/ui/rating.tsx": `import { createParts } from "@ui-sdk/react/primitive";
import { rating } from "@/lib/rating";
const parts = createParts(rating, { root: "div", "star-icon": "span" });
export const RatingStarIcon = parts.StarIcon;
export { parts as RatingParts };
`,
      "lib/rating.ts": DOCS_AGENT_RATING,
      "app/page.tsx": `import { Dialog, Title } from "@/components/ui/dialog";
import { DialogHeading, RatingParts, RatingStarIcon } from "@/components/ui";
import * as Ui from "@/components/ui/dialog";

export default function Page() {
  return (
    <Dialog>
      <Title>One</Title>
      <DialogHeading>Two</DialogHeading>
      <Ui.Tooltip.Tooltip />
      <RatingParts.Root>
        <RatingStarIcon />
      </RatingParts.Root>
    </Dialog>
  );
}
`,
    });

    const index = await indexProject(fixture.rootDir);

    expect(
      index.partInstances.map(({ entry, part, resolution, tagName }) => [
        tagName,
        entry ?? "local",
        part,
        resolution,
      ])
    ).toEqual([
      ["Dialog", "@ui-sdk/react/dialog", "Dialog", "local-module"],
      ["Title", "@ui-sdk/react/dialog", "DialogTitle", "local-module"],
      ["DialogHeading", "@ui-sdk/react/dialog", "DialogTitle", "local-module"],
      [
        "Ui.Tooltip.Tooltip",
        "@ui-sdk/react/tooltip",
        "Tooltip",
        "local-namespace",
      ],
      ["RatingParts.Root", "local", "Root", "local-namespace"],
      ["RatingStarIcon", "local", "StarIcon", "local-module"],
    ]);
    expect(
      index.localPartModules.map(({ file, parts }) => [file, parts.length])
    ).toEqual([
      ["components/ui/dialog.tsx", 2 + 5],
      ["components/ui/index.ts", 4],
      ["components/ui/rating.tsx", 3],
    ]);
  });

  it("names generated parts in Pascal case", () => {
    expect(toPartName("star")).toBe("Star");
    expect(toPartName("tab-icon")).toBe("TabIcon");
    expect(toPartName("tabIcon")).toBe("TabIcon");
    expect(toPartName("item_label")).toBe("ItemLabel");
  });

  it("records a root without a tag and computed or spread mappings", async () => {
    const fixture = await createIndexFixture({
      "src/rating.ts": DOCS_AGENT_RATING,
      "src/parts.ts": `import { createParts } from "@ui-sdk/react/primitive";
import { rating } from "./rating";
const slotName = "star";
const base = { star: "button" };
export const { Root, [slotName]: Dynamic } = createParts(rating, {
  ...base,
  [slotName]: "button",
  thumb: Thumb,
});
`,
    });

    const json = await indexJson(fixture.rootDir);

    expect(json.partsMaps).toMatchObject([
      {
        bindings: [{ localName: "Root", part: "Root" }],
        parts: [
          { part: "Root", slot: "root", tag: null },
          { part: "Thumb", slot: "thumb", tag: null },
        ],
      },
    ]);
    expect(
      (json.boundaries as { reason: string; subject: string }[]).map(
        ({ reason, subject }) => [reason, subject]
      )
    ).toEqual([
      ["computed-part-name", "createParts"],
      ["unresolvable-spread", "createParts"],
      ["computed-part-name", "createParts"],
    ]);
  });

  it("marks primitives it can't trace as boundaries", async () => {
    const fixture = await createIndexFixture({
      "src/parts.ts": `import { createParts } from "@ui-sdk/react/primitive";
import { definePrimitive } from "@ui-sdk/core";
import { tabs } from "@acme/primitives";
import { missing } from "./not-here";
import { notPrimitive } from "./helpers";

const config = { name: "x" };
export const fromConfig = definePrimitive(config);

createParts(tabs, { root: "div" });
createParts(missing, { root: "div" });
createParts(notPrimitive, { root: "div" });
createParts(makePrimitive(), { root: "div" });
createParts(definePrimitive({ name: "inline", state: () => ({}), api: () => ({}), slots: (slot) => ({ root: slot({}) }) }), { root: "div" });
`,
      "src/helpers.ts": "export const notPrimitive = 1;\n",
    });

    const json = await indexJson(fixture.rootDir);

    expect(
      (json.partsMaps as { primitive: unknown }[]).map(
        ({ primitive }) => primitive
      )
    ).toEqual([
      {
        exportName: "tabs",
        kind: "outside-scan",
        specifier: "@acme/primitives",
      },
      { exportName: "missing", kind: "outside-scan", specifier: "./not-here" },
      { expression: "./helpers#notPrimitive", kind: "unresolved" },
      { expression: "makePrimitive()", kind: "unresolved" },
      { kind: "resolved", primitive: "src/parts.ts:14:13" },
    ]);
    expect(
      (json.boundaries as { reason: string; subject: string }[]).map(
        ({ reason, subject }) => [reason, subject]
      )
    ).toEqual([
      ["primitive-config-unresolved", "fromConfig"],
      ["primitive-outside-scan", "tabs from @acme/primitives"],
      ["primitive-outside-scan", "missing from ./not-here"],
      ["primitive-unresolved", "./helpers#notPrimitive"],
      ["primitive-unresolved", "makePrimitive()"],
    ]);
  });
});

describe("getUiSdkIndex: a monorepo primitives package", () => {
  const writeMonorepo = () =>
    createIndexFixture({
      "apps/web/package.json": `${JSON.stringify({
        dependencies: {
          "@acme/primitives": "workspace:*",
          "@ui-sdk/core": "0.1.0-beta.24",
          "@ui-sdk/react": "0.1.0-beta.24",
          react: "19.2.4",
          "react-dom": "19.2.4",
        },
        name: "web",
      })}\n`,
      "apps/web/src/app.tsx": `import { MuteButton, RatingParts } from "@acme/primitives";
import { createParts } from "@ui-sdk/react/primitive";
import { rating } from "@acme/primitives/rating";
import { Button } from "@ui-sdk/react/button";

const { Root: LocalRating } = createParts(rating, { root: "div" });

export function App() {
  return (
    <main>
      <LocalRating aria-label="Rating" />
      <MuteButton>Mute</MuteButton>
      <RatingParts.Root />
      <Button>Save</Button>
    </main>
  );
}
`,
      "apps/web/tsconfig.json": `${JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          jsx: "react-jsx",
          paths: {
            "@acme/primitives": ["../../packages/primitives/src/index.ts"],
            "@acme/primitives/*": ["../../packages/primitives/src/*"],
          },
        },
      })}\n`,
      "packages/primitives/package.json": `${JSON.stringify({
        dependencies: {
          "@ui-sdk/core": "0.1.0-beta.24",
          "@ui-sdk/react": "0.1.0-beta.24",
        },
        main: "src/index.ts",
        peerDependencies: { react: "19.2.4" },
        name: "@acme/primitives",
      })}\n`,
      "packages/primitives/src/index.ts": `export { MuteButton } from "./mute-button-parts";
export { rating } from "./rating";
`,
      "packages/primitives/src/mute-button-parts.tsx": `import { createParts } from "@ui-sdk/react/primitive";
import { muteButton } from "./mute-button";
export const { Root: MuteButton } = createParts(muteButton, { root: "button" });
`,
      "packages/primitives/src/mute-button.ts": DOCS_MUTE_BUTTON,
      "packages/primitives/src/rating.ts": DOCS_AGENT_RATING,
      "pnpm-workspace.yaml": 'packages:\n  - "apps/*"\n  - "packages/*"\n',
    });

  it("indexes the primitives package on its own", async () => {
    const fixture = await writeMonorepo();
    const packageRoot = path.join(fixture.rootDir, "packages", "primitives");

    const json = await indexJson(packageRoot, fixture.rootDir);

    expect(
      (
        json.primitives as {
          exportNames: string[];
          file: string;
          name: unknown;
        }[]
      ).map(({ exportNames, file, name }) => ({ exportNames, file, name }))
    ).toEqual([
      {
        exportNames: ["muteButton"],
        file: "src/mute-button.ts",
        name: { kind: "static", value: "mute-button" },
      },
      {
        exportNames: ["rating"],
        file: "src/rating.ts",
        name: { kind: "static", value: "rating" },
      },
    ]);
    expect(json.partsMaps).toMatchObject([
      {
        file: "src/mute-button-parts.tsx",
        primitive: { kind: "resolved", primitive: "src/mute-button.ts:3:20" },
      },
    ]);
    expect(json.localPartModules).toEqual([
      {
        file: "src/index.ts",
        parts: [
          expect.objectContaining({ exportName: "MuteButton", part: "Root" }),
        ],
      },
      {
        file: "src/mute-button-parts.tsx",
        parts: [
          expect.objectContaining({ exportName: "MuteButton", part: "Root" }),
        ],
      },
    ]);
  });

  it("treats primitives from the package as outside the app's scan", async () => {
    const fixture = await writeMonorepo();
    const appRoot = path.join(fixture.rootDir, "apps", "web");

    const json = await indexJson(appRoot, fixture.rootDir);

    expect(json.detection).toEqual({
      declared: true,
      imported: true,
      reactImported: true,
    });
    expect(json.partsMaps).toMatchObject([
      {
        file: "src/app.tsx",
        primitive: {
          exportName: "rating",
          kind: "outside-scan",
          specifier: "@acme/primitives/rating",
        },
      },
    ]);
    expect(
      (json.partInstances as { tagName: string }[]).map(
        ({ tagName }) => tagName
      )
    ).toEqual(["LocalRating", "Button"]);
    expect(json.boundaries).toEqual([
      expect.objectContaining({
        file: "src/app.tsx",
        message:
          "The primitive rating from @acme/primitives/rating is defined outside the scanned files.",
        reason: "primitive-outside-scan",
      }),
    ]);
  });
});
