import type { AuditEvidence, AuditRule, AuditRuleResult } from "../audit";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkIndex, type UiSdkImport } from "../ui-sdk/index";
import {
  getUiSdkComponent,
  getUiSdkComponentEntries,
  getUiSdkManifest,
  isUiSdkPublicEntry,
} from "../ui-sdk/manifest";
import { notApplicable, pass } from "./rule-result";

const CORE_PACKAGE = "@ui-sdk/core";
const REACT_PACKAGE = "@ui-sdk/react";
const CHECKED_PACKAGES = new Set([CORE_PACKAGE, REACT_PACKAGE]);
const BUILD_OUTPUT_SEGMENTS = new Set(["cjs", "dist", "esm", "src"]);
const INTERNAL_SEGMENT = "internal";
const MODULE_EXTENSION_PATTERN = /\.(?:d\.)?[cm]?[jt]sx?$/;

/**
 * Why a specifier isn't public.
 * - `root`: the `@ui-sdk/react` package root.
 * - `internal`: an `internal/` path.
 * - `build-output`: a path into the published files (`dist/…`).
 * - `unknown-entry`: a single entry name the manifest doesn't list.
 */
type OffenceKind = "build-output" | "internal" | "root" | "unknown-entry";

interface Offence {
  readonly entry: string | null;
  readonly import: UiSdkImport;
  readonly kind: OffenceKind;
}

const getSubpathSegments = (specifier: string, packageName: string): string[] =>
  specifier
    .slice(packageName.length)
    .split("/")
    .filter((segment) => segment.length > 0);

const getOffenceKind = (uiSdkImport: UiSdkImport): OffenceKind => {
  const segments = getSubpathSegments(
    uiSdkImport.specifier,
    uiSdkImport.packageName
  );
  const [first] = segments;

  if (first === undefined) {
    return "root";
  }

  if (segments.includes(INTERNAL_SEGMENT)) {
    return "internal";
  }

  return segments.length === 1 && !BUILD_OUTPUT_SEGMENTS.has(first)
    ? "unknown-entry"
    : "build-output";
};

/** `@ui-sdk/react/dist/components/select/index.js` → `@ui-sdk/react/select`. */
const getEntryFromPath = (uiSdkImport: UiSdkImport): string | null => {
  const segments = getSubpathSegments(
    uiSdkImport.specifier,
    uiSdkImport.packageName
  );

  for (const segment of segments) {
    const entry = `${uiSdkImport.packageName}/${segment.replace(MODULE_EXTENSION_PATTERN, "")}`;

    if (isUiSdkPublicEntry(entry)) {
      return entry;
    }
  }

  return null;
};

/** `DialogTitle` from the `@ui-sdk/react` root → `@ui-sdk/react/dialog`. */
const getEntryFromExportName = (uiSdkImport: UiSdkImport): string | null => {
  const { exportName } = uiSdkImport;

  if (uiSdkImport.packageName !== REACT_PACKAGE || !exportName) {
    return null;
  }

  return (
    getUiSdkComponentEntries().find((entry) =>
      getUiSdkComponent(entry)?.parts.includes(exportName)
    ) ?? null
  );
};

/**
 * An `internal/` path isn't mapped by its segments: an internal helper
 * named like a component isn't that component's public entry.
 */
const toOffence = (uiSdkImport: UiSdkImport): Offence => {
  const kind = getOffenceKind(uiSdkImport);
  const entryFromPath =
    kind === "internal" ? null : getEntryFromPath(uiSdkImport);

  return {
    entry: entryFromPath ?? getEntryFromExportName(uiSdkImport),
    import: uiSdkImport,
    kind,
  };
};

const OFFENCE_REASONS: Readonly<Record<OffenceKind, string>> = {
  "build-output": "is a path into the package's published files",
  internal: "is internal to UI SDK",
  root: "is the package root, not a component entry",
  "unknown-entry": "isn't a public entry",
};

const describeOffence = (offence: Offence): string => {
  const { specifier, typeOnly } = offence.import;
  const subject = typeOnly ? "A type-only import of" : "An import of";
  const fix = offence.entry ? `; import from \`${offence.entry}\` instead` : "";

  return `${subject} \`${specifier}\` ${OFFENCE_REASONS[offence.kind]}${fix}.`;
};

const toEvidence = (offence: Offence): AuditEvidence => ({
  filePath: offence.import.file,
  line: offence.import.line,
  message: describeOffence(offence),
});

const getRemediation = (offences: readonly Offence[]): string => {
  const replacements = new Set(
    offences.map((offence) => `${offence.import.specifier} ${offence.entry}`)
  );
  const [only] = offences;

  if (replacements.size === 1 && only?.entry) {
    return `Import from \`${only.entry}\` instead of \`${only.import.specifier}\`.`;
  }

  if (offences.every((offence) => offence.entry)) {
    return "Replace each import with the public entry its evidence names.";
  }

  return `Import each part from its public entry (\`${REACT_PACKAGE}/<component>\` or a \`${CORE_PACKAGE}\` entry) instead of a package root, \`internal/\` or \`dist/\` path.`;
};

/**
 * D5: an entry name the manifest doesn't list may be public in a UI SDK
 * version the manifest doesn't cover, so it is an advisory there. Roots,
 * `internal/` and build paths are never public, whatever the version.
 */
const getUnsupportedVersionAdvisory = (
  offences: readonly Offence[],
  reactVersion: string
): AuditRuleResult => ({
  confidence: "low",
  evidence: offences.map((offence) => ({
    ...toEvidence(offence),
    message: `\`${offence.import.specifier}\` isn't in the UI SDK manifest, but \`${REACT_PACKAGE}@${reactVersion}\` is outside the versions it covers (\`${getUiSdkManifest().supportedRange}\`), so it may be a newer public entry.`,
  })),
  remediation: `Check that \`${offences[0]?.import.specifier}\` is a public entry of the installed UI SDK version.`,
  status: "advisory",
});

const uiSdkPublicEntriesOnlyRule: AuditRule = {
  adapters: ["core"],
  category: "foundation",
  confidence: "low",
  description:
    "Checks that UI SDK apps import @ui-sdk/react and @ui-sdk/core only from public entries, never a package root, internal or dist path.",
  id: "ui-sdk-public-entries-only",
  maxScore: 2,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const imports = (
      await getUiSdkIndex(project, filesystemRoot)
    ).imports.filter((uiSdkImport) =>
      CHECKED_PACKAGES.has(uiSdkImport.packageName)
    );

    if (imports.length === 0) {
      return notApplicable(
        `No \`${REACT_PACKAGE}\` or \`${CORE_PACKAGE}\` imports were found.`
      );
    }

    const offences = imports
      .filter((uiSdkImport) => !uiSdkImport.publicEntry)
      .map(toOffence);
    const versionKnown = project.uiSdk?.supported !== false;
    const fails = offences.filter(
      (offence) => versionKnown || offence.kind !== "unknown-entry"
    );

    if (fails.length > 0) {
      return {
        evidence: fails.map(toEvidence),
        remediation: getRemediation(fails),
        status: "fail",
      };
    }

    if (offences.length > 0) {
      return getUnsupportedVersionAdvisory(
        offences,
        project.uiSdk?.reactVersion ?? ""
      );
    }

    return pass(
      `All ${imports.length} UI SDK import${imports.length === 1 ? "" : "s"} use public entries.`
    );
  },
  severity: "error",
  title: "UI SDK imports use public entries",
};

export { uiSdkPublicEntriesOnlyRule };
