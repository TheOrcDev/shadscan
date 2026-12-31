import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildUiSdkManifest,
  deriveSupportedRange,
  findStaleUiSdkManifest,
  parseCompositionTrees,
  renderUiSdkManifest,
  resolveUiSdkPackageRoots,
  UI_SDK_MANIFEST_PATH,
} from "../scripts/ui-sdk-manifest-builder";
import { discoverProject } from "../src/discovery";
import {
  getUiSdkComponent,
  getUiSdkComponentEntries,
  getUiSdkManifest,
  getUiSdkPartParents,
  isUiSdkPublicEntry,
  isUiSdkRangeSupported,
  isUiSdkVersionSupported,
} from "../src/ui-sdk/manifest";
import {
  isUiSdkAutoSecretControl,
  UI_SDK_MANIFEST_OVERLAY,
} from "../src/ui-sdk/manifest-overlay";
import {
  satisfiesVersionRange,
  versionRangesIntersect,
} from "../src/ui-sdk/version-range";
import { createUiSdkFixture, type RuleFixture } from "./rule-fixture";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const REACT_PACKAGE_DIR = path.dirname(
  createRequire(import.meta.url).resolve("@ui-sdk/react/package.json")
);
const OVERLAY_PART_KEYS = ["content", "names", "part", "trigger"] as const;

const fixtures: RuleFixture[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true }))
  );
});

const listComponentDocEntries = async (): Promise<string[]> =>
  (await readdir(path.join(REACT_PACKAGE_DIR, "docs/components")))
    .filter((file) => file.endsWith(".md"))
    .map((file) => `@ui-sdk/react/${file.slice(0, -".md".length)}`);

/** Every `{ entry, part, … }` reference in the overlay, with its location. */
const collectOverlayPartRefs = (): {
  entry: string;
  label: string;
  part: string;
}[] =>
  Object.entries(UI_SDK_MANIFEST_OVERLAY).flatMap(([key, value]) =>
    Array.isArray(value)
      ? value.flatMap((ref: Record<string, string>) =>
          OVERLAY_PART_KEYS.filter((partKey) => partKey in ref).map(
            (partKey) => ({
              entry: ref.entry as string,
              label: `${key}.${partKey}`,
              part: ref[partKey] as string,
            })
          )
        )
      : []
  );

describe("generated UI SDK manifest", () => {
  it("lists every shipped @ui-sdk/react component and entry", async () => {
    const docEntries = await listComponentDocEntries();
    const manifest = getUiSdkManifest();

    expect(docEntries).toHaveLength(55);
    expect(getUiSdkComponentEntries()).toEqual(docEntries.sort());
    expect(manifest.entries).toHaveLength(68);
    expect(manifest.entries).toContain("@ui-sdk/react/agent");
    expect(manifest.entries).not.toContain("@ui-sdk/react/package.json");
    expect(manifest.version).toBe("0.1.0-beta.24");
  });

  it("records composition trees for the 50 pages that draw one", () => {
    const components = Object.values(getUiSdkManifest().components);
    const withTrees = components.filter(
      (component) => component.roots.length > 0
    );

    expect(withTrees).toHaveLength(50);
    expect(getUiSdkComponent("@ui-sdk/react/button")).toMatchObject({
      parents: {},
      parts: ["Button"],
      roots: [],
    });
  });

  it("knows the dialog's parts, parents and data attributes", () => {
    const dialog = getUiSdkComponent("@ui-sdk/react/dialog");

    expect(dialog?.parts).toEqual([
      "Dialog",
      "DialogBackdrop",
      "DialogClose",
      "DialogContent",
      "DialogDescription",
      "DialogShortcut",
      "DialogTitle",
      "DialogTrigger",
    ]);
    expect(dialog?.roots).toEqual(["Dialog"]);
    expect(dialog?.parents).toMatchObject({
      DialogContent: ["Dialog"],
      DialogTitle: ["DialogContent"],
      DialogTrigger: ["Dialog"],
    });
    expect(dialog?.dataSlots.DialogContent).toBe("dialog-content");
    expect(dialog?.dataAttributes.DialogTrigger).toEqual([
      "data-closed",
      "data-disabled",
      "data-open",
    ]);
    // DialogShortcut is exported but no tree places it.
    expect(
      getUiSdkPartParents("@ui-sdk/react/dialog", "DialogShortcut")
    ).toBeNull();
  });

  it("knows the select and tabs trees", () => {
    expect(getUiSdkPartParents("@ui-sdk/react/select", "SelectItem")).toEqual([
      "SelectContent",
    ]);
    expect(getUiSdkPartParents("@ui-sdk/react/select", "SelectValue")).toEqual([
      "SelectTrigger",
    ]);
    // Exported parts the headings don't list still count as parts.
    expect(getUiSdkComponent("@ui-sdk/react/select")?.parts).toContain(
      "SelectGroup"
    );
    expect(getUiSdkPartParents("@ui-sdk/react/tabs", "TabsTab")).toEqual([
      "TabsList",
    ]);
    expect(getUiSdkPartParents("@ui-sdk/react/tabs", "TabsPanel")).toEqual([
      "Tabs",
    ]);
  });

  it("keeps a part that is both a root and a child", () => {
    const toggle = getUiSdkComponent("@ui-sdk/react/toggle");

    expect(toggle?.roots).toEqual(["Toggle", "ToggleGroup"]);
    expect(toggle?.parents.Toggle).toEqual(["ToggleGroup"]);
  });

  it("only records parents for the entry's own parts", () => {
    const field = getUiSdkComponent("@ui-sdk/react/field");

    expect(field?.parents.FieldLabel).toEqual(["Field"]);
    expect(field?.parents).not.toHaveProperty("Input");
  });

  it("reads the agent key table", () => {
    const withAgentKeys = Object.entries(getUiSdkManifest().components)
      .filter(([, component]) => component.agentKey)
      .map(([entry]) => entry);

    expect(withAgentKeys).toEqual([
      "@ui-sdk/react/accordion",
      "@ui-sdk/react/checkbox",
      "@ui-sdk/react/field",
      "@ui-sdk/react/number-input",
      "@ui-sdk/react/otp-input",
      "@ui-sdk/react/select",
      "@ui-sdk/react/tabs",
    ]);
    expect(getUiSdkComponent("@ui-sdk/react/select")?.agentKey).toMatchObject({
      actions: ["setOpen", "setValue", "clear", "setQuery"],
      closed: true,
      reveals: false,
      secret: false,
    });
    expect(getUiSdkComponent("@ui-sdk/react/otp-input")?.agentKey?.secret).toBe(
      true
    );
    expect(getUiSdkComponent("@ui-sdk/react/field")?.agentKey).toMatchObject({
      actions: [],
      shown: true,
    });
  });

  it("lists public entries of both packages", () => {
    expect(isUiSdkPublicEntry("@ui-sdk/react/select")).toBe(true);
    expect(isUiSdkPublicEntry("@ui-sdk/core")).toBe(true);
    expect(isUiSdkPublicEntry("@ui-sdk/core/layer.css")).toBe(true);
    expect(isUiSdkPublicEntry("@ui-sdk/react")).toBe(false);
    expect(isUiSdkPublicEntry("@ui-sdk/core/internal/thing")).toBe(false);
  });

  it("is fresh and byte-stable against the pinned devDependency", async () => {
    const roots = resolveUiSdkPackageRoots();
    const [first, second, committed] = await Promise.all([
      buildUiSdkManifest(roots),
      buildUiSdkManifest(roots),
      readFile(UI_SDK_MANIFEST_PATH, "utf8"),
    ]);

    expect(renderUiSdkManifest(first)).toBe(renderUiSdkManifest(second));
    expect(renderUiSdkManifest(first)).toBe(committed);
  });
});

describe("UI SDK manifest --check", () => {
  const writeTempManifest = async (content: string): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), "shadscan-ui-sdk-manifest-"));
    tempDirs.push(dir);
    const manifestPath = path.join(dir, "manifest.generated.json");
    await writeFile(manifestPath, content);
    return manifestPath;
  };

  it("fails on a stale manifest and passes on a fresh one", async () => {
    const manifest = await buildUiSdkManifest(resolveUiSdkPackageRoots());
    const expected = renderUiSdkManifest(manifest);
    const dialog = manifest.components["@ui-sdk/react/dialog"];
    const stale = renderUiSdkManifest({
      ...manifest,
      components: {
        ...manifest.components,
        "@ui-sdk/react/dialog": {
          ...(dialog as NonNullable<typeof dialog>),
          parts: ["Dialog"],
        },
      },
    });

    await expect(
      findStaleUiSdkManifest(await writeTempManifest(stale), expected)
    ).resolves.toContain("stale. Run `pnpm docs:ui-sdk`");
    await expect(
      findStaleUiSdkManifest(await writeTempManifest(expected), expected)
    ).resolves.toBeNull();
    await expect(
      findStaleUiSdkManifest(path.join(tmpdir(), "missing.json"), expected)
    ).resolves.toContain("stale");
  });

  it("passes the committed manifest from the command line", async () => {
    const result = await execa(
      process.execPath,
      ["--import", "tsx", "scripts/generate-ui-sdk-manifest.ts", "--check"],
      { cwd: PACKAGE_DIR, reject: false }
    );

    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
  });

  it("rejects a Composition tree line it can't read", () => {
    expect(() =>
      parseCompositionTrees([
        "```text",
        "Dialog",
        "├── DialogTitle (one)",
        "```",
      ])
    ).toThrow("Unrecognized Composition tree line");
    expect(
      parseCompositionTrees([
        "```text",
        "Input",
        "",
        "InputGroup",
        "└── Input",
        "```",
      ])
    ).toEqual([
      { name: "Input", parent: null },
      { name: "InputGroup", parent: null },
      { name: "Input", parent: "InputGroup" },
    ]);
  });
});

describe("UI SDK manifest overlay", () => {
  it("names only parts the manifest has", () => {
    const refs = collectOverlayPartRefs();
    const unknown = refs.filter(
      ({ entry, part }) => !getUiSdkComponent(entry)?.parts.includes(part)
    );

    expect(refs.length).toBeGreaterThan(50);
    expect(unknown).toEqual([]);
  });

  it("was reviewed against the manifest's version", () => {
    expect(UI_SDK_MANIFEST_OVERLAY.verifiedVersion).toBe(
      getUiSdkManifest().version
    );
  });

  it("agrees with the agent key table on secret components", () => {
    const secretEntries = Object.entries(getUiSdkManifest().components)
      .filter(([, component]) => component.agentKey?.secret)
      .map(([entry]) => entry);
    const autoSecretEntries = UI_SDK_MANIFEST_OVERLAY.autoSecretParts.map(
      ({ entry }) => entry
    );

    for (const entry of secretEntries) {
      expect(autoSecretEntries).toContain(entry);
    }
  });

  it("recognizes password, card and one-time-code controls", () => {
    expect(isUiSdkAutoSecretControl({ type: "password" })).toBe(true);
    expect(isUiSdkAutoSecretControl({ autoComplete: "cc-number" })).toBe(true);
    expect(isUiSdkAutoSecretControl({ autoComplete: "one-time-code" })).toBe(
      true
    );
    expect(
      isUiSdkAutoSecretControl({ autoComplete: "email", type: "text" })
    ).toBe(false);
  });
});

describe("UI SDK supported range", () => {
  it("covers this beta and later prereleases of the same line", () => {
    expect(getUiSdkManifest().supportedRange).toBe(">=0.1.0-beta.24 <0.1.0");
    expect(isUiSdkVersionSupported("0.1.0-beta.24")).toBe(true);
    expect(isUiSdkVersionSupported("0.1.0-beta.25")).toBe(true);
    expect(isUiSdkVersionSupported("0.1.0-beta.100")).toBe(true);
    expect(isUiSdkVersionSupported("0.1.0-rc.1")).toBe(true);
    expect(isUiSdkVersionSupported("0.1.0-beta.23")).toBe(false);
    expect(isUiSdkVersionSupported("0.1.0-alpha.30")).toBe(false);
    expect(isUiSdkVersionSupported("0.1.0")).toBe(false);
    expect(isUiSdkVersionSupported("0.2.0")).toBe(false);
  });

  it("checks declared ranges for overlap", () => {
    expect(isUiSdkRangeSupported("0.1.0-beta.24")).toBe(true);
    expect(isUiSdkRangeSupported("^0.1.0-beta.24")).toBe(true);
    expect(isUiSdkRangeSupported("~0.1.0-beta.20")).toBe(true);
    expect(isUiSdkRangeSupported(">=0.1.0-beta.30")).toBe(true);
    expect(isUiSdkRangeSupported("0.1.0-beta.20 || 0.1.0-beta.24")).toBe(true);
    expect(isUiSdkRangeSupported("0.1.0-beta.20")).toBe(false);
    expect(isUiSdkRangeSupported("<0.1.0-beta.24")).toBe(false);
    expect(isUiSdkRangeSupported("0.1.x")).toBe(false);
    expect(isUiSdkRangeSupported("^0.2.0")).toBe(false);
  });

  it("can't rule out ranges that aren't semver", () => {
    for (const range of ["workspace:*", "latest", "catalog:", "*", ""]) {
      expect(isUiSdkRangeSupported(range)).toBe(true);
    }
  });

  it("drives ProjectDiscovery.uiSdk.supported", async () => {
    const outdated = await createUiSdkFixture({ version: "0.1.0-beta.20" });
    fixtures.push(outdated);

    expect((await discoverProject(outdated.rootDir)).uiSdk).toEqual({
      coreVersion: "0.1.0-beta.20",
      reactVersion: "0.1.0-beta.20",
      supported: false,
    });
  });

  it("derives a range for prerelease and stable versions", () => {
    expect(deriveSupportedRange("0.1.0-beta.24")).toBe(
      ">=0.1.0-beta.24 <0.1.0"
    );
    expect(deriveSupportedRange("0.2.3")).toBe(">=0.2.3 <0.3.0-0");
    expect(deriveSupportedRange("1.4.0")).toBe(">=1.4.0 <2.0.0-0");
  });
});

describe("version-range comparator", () => {
  it("orders prereleases by semver precedence", () => {
    expect(satisfiesVersionRange("1.0.0-beta.10", ">1.0.0-beta.9")).toBe(true);
    expect(satisfiesVersionRange("1.0.0-beta", ">1.0.0-alpha.9")).toBe(true);
    expect(satisfiesVersionRange("1.0.0-alpha.1", ">1.0.0-alpha")).toBe(true);
    expect(satisfiesVersionRange("1.0.0-alpha.beta", ">1.0.0-alpha.1")).toBe(
      true
    );
    expect(satisfiesVersionRange("1.0.0-rc.1", "<1.0.0")).toBe(true);
    expect(satisfiesVersionRange("1.0.0+build.5", "=1.0.0")).toBe(true);
    expect(satisfiesVersionRange("not-a-version", "*")).toBe(false);
  });

  it("expands caret, tilde, partial and hyphen ranges", () => {
    expect(satisfiesVersionRange("1.9.9", "^1.2.3")).toBe(true);
    expect(satisfiesVersionRange("2.0.0", "^1.2.3")).toBe(false);
    expect(satisfiesVersionRange("0.2.9", "^0.2.3")).toBe(true);
    expect(satisfiesVersionRange("0.3.0", "^0.2.3")).toBe(false);
    expect(satisfiesVersionRange("0.0.4", "^0.0.3")).toBe(false);
    expect(satisfiesVersionRange("0.9.0", "^0")).toBe(true);
    expect(satisfiesVersionRange("1.2.9", "~1.2.3")).toBe(true);
    expect(satisfiesVersionRange("1.3.0", "~1.2.3")).toBe(false);
    expect(satisfiesVersionRange("1.2.7", "1.2.x")).toBe(true);
    expect(satisfiesVersionRange("1.3.0", "1.2")).toBe(false);
    expect(satisfiesVersionRange("1.3.0", ">1.2")).toBe(true);
    expect(satisfiesVersionRange("1.2.5", ">1.2")).toBe(false);
    expect(satisfiesVersionRange("1.2.9", "<=1.2")).toBe(true);
    expect(satisfiesVersionRange("2.5.0", "1.0.0 - 2")).toBe(true);
    expect(satisfiesVersionRange("3.0.0", "1.0.0 - 2")).toBe(false);
    expect(satisfiesVersionRange("1.5.0", ">= 1.0.0 < 2.0.0")).toBe(true);
  });

  it("intersects ranges and reports unknown syntax", () => {
    expect(versionRangesIntersect("^1.2.3", ">=1.9.0")).toBe(true);
    expect(versionRangesIntersect("^1.2.3", ">=2.0.0")).toBe(false);
    expect(versionRangesIntersect("<=1.0.0", ">=1.0.0")).toBe(true);
    expect(versionRangesIntersect("<1.0.0", ">=1.0.0")).toBe(false);
    expect(versionRangesIntersect("<*", "*")).toBe(false);
    expect(versionRangesIntersect("workspace:^", "*")).toBeNull();
  });
});
