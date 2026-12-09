import manifestJson from "./manifest.generated.json";
import {
  type UiSdkComponent,
  type UiSdkManifest,
  UiSdkManifestSchema,
} from "./manifest-schema";
import { satisfiesVersionRange, versionRangesIntersect } from "./version-range";

let cachedManifest: UiSdkManifest | undefined;

/**
 * The generated UI SDK manifest, validated once on first use so importing
 * this module (discovery does) costs nothing until a UI SDK project is seen.
 */
const getUiSdkManifest = (): UiSdkManifest => {
  cachedManifest ??= UiSdkManifestSchema.parse(manifestJson);
  return cachedManifest;
};

/** The shipped component behind a public entry (`@ui-sdk/react/dialog`). */
const getUiSdkComponent = (entry: string): UiSdkComponent | null =>
  getUiSdkManifest().components[entry] ?? null;

/** Every `@ui-sdk/react` entry that ships a component, in manifest order. */
const getUiSdkComponentEntries = (): string[] =>
  Object.keys(getUiSdkManifest().components);

/** Whether a specifier is a public `@ui-sdk/react` or `@ui-sdk/core` entry. */
const isUiSdkPublicEntry = (specifier: string): boolean => {
  const manifest = getUiSdkManifest();

  return (
    manifest.entries.includes(specifier) ||
    manifest.coreEntries.includes(specifier)
  );
};

/**
 * The parts `part` may sit directly under, from the component's Composition
 * trees. `[]` means it's drawn only as a root; `null` means no tree places it
 * (or the entry or part is unknown), so its placement can't be checked.
 */
const getUiSdkPartParents = (
  entry: string,
  part: string
): readonly string[] | null => getUiSdkComponent(entry)?.parents[part] ?? null;

/** Whether an exact `@ui-sdk/react` version is in the supported range. */
const isUiSdkVersionSupported = (version: string): boolean =>
  satisfiesVersionRange(version, getUiSdkManifest().supportedRange);

/**
 * Whether a declared `@ui-sdk/react` range can resolve to a supported
 * version (plan decision D5). A declaration that isn't a semver range
 * (`workspace:*`, `catalog:`, `latest`, an alias) can't be ruled out without
 * reading `node_modules`, which discovery never does, so it counts as
 * supported; the foundation rule reports it as uncomparable instead.
 */
const isUiSdkRangeSupported = (declaredRange: string): boolean =>
  versionRangesIntersect(declaredRange, getUiSdkManifest().supportedRange) ??
  true;

export type {
  UiSdkAgentKey,
  UiSdkComponent,
  UiSdkManifest,
} from "./manifest-schema";
export {
  getUiSdkComponent,
  getUiSdkComponentEntries,
  getUiSdkManifest,
  getUiSdkPartParents,
  isUiSdkPublicEntry,
  isUiSdkRangeSupported,
  isUiSdkVersionSupported,
};
