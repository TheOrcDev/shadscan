import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AuditEvidence, AuditRule, AuditRuleResult } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkManifest } from "../ui-sdk/manifest";
import {
  isVersionRange,
  versionRangesIntersect,
} from "../ui-sdk/version-range";
import { notApplicable, pass } from "./rule-result";

const CORE_PACKAGE = "@ui-sdk/core";
const REACT_PACKAGE = "@ui-sdk/react";
const REACT_RUNTIME_PACKAGES = ["react", "react-dom"] as const;
const TYPES_REACT_PACKAGE = "@types/react";
/** React 19, including its prereleases (`19.0.0-rc.1`). */
const MINIMUM_REACT_RANGE = ">=19.0.0-0";
const MINIMUM_TYPES_REACT_VERSION = "19.2.10";
const MINIMUM_TYPES_REACT_RANGE = `>=${MINIMUM_TYPES_REACT_VERSION}`;
const EXACT_PREFIX_PATTERN = /^(?:=\s*)?v?(?=\d)/;

interface DependencyLocation {
  readonly filePath?: string;
  /** Declared only by the workspace root (discovery's hoisting fallback). */
  readonly hoisted: boolean;
  readonly line?: number;
}

interface DeclaredPackage {
  readonly location: DependencyLocation;
  readonly name: string;
  readonly range: string;
}

interface Problem {
  readonly evidence: AuditEvidence;
  readonly remediation: string;
}

interface Findings {
  readonly advisories: Problem[];
  readonly fails: Problem[];
}

interface ManifestTexts {
  readonly project: string | null;
  readonly root: string | null;
}

interface PackageReader {
  readonly find: (name: string) => DeclaredPackage | null;
  readonly locate: (name: string, range: string) => DeclaredPackage;
}

const readText = async (filePath: string): Promise<string | null> => {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
};

const getRootManifestPath = (project: ProjectDiscovery): string =>
  path.join(project.packageManagerRoot, "package.json");

const readManifestTexts = async (
  project: ProjectDiscovery
): Promise<ManifestTexts> => {
  const rootManifestPath = getRootManifestPath(project);
  const isOwnRoot =
    path.resolve(rootManifestPath) === path.resolve(project.paths.packageJson);

  return {
    project: await readText(project.paths.packageJson),
    root: isOwnRoot ? null : await readText(rootManifestPath),
  };
};

const getKeyLine = (
  content: string | null,
  name: string
): number | undefined => {
  const index =
    content?.split("\n").findIndex((line) => line.includes(`"${name}"`)) ?? -1;

  return index === -1 ? undefined : index + 1;
};

/**
 * Packages are cited at the `package.json` line that declares them: the
 * project's own, or the workspace root's when only the root declares it.
 */
const createPackageReader = (
  project: ProjectDiscovery,
  texts: ManifestTexts
): PackageReader => {
  const locate = (name: string, range: string): DeclaredPackage => {
    const hoisted = project.dependencies[name] === undefined;

    return {
      location: hoisted
        ? {
            filePath: getRootManifestPath(project),
            hoisted,
            line: getKeyLine(texts.root, name),
          }
        : {
            filePath: project.paths.packageJson,
            hoisted,
            line: getKeyLine(texts.project, name),
          },
      name,
      range,
    };
  };

  return {
    find: (name) => {
      const range = project.dependencies[name];
      return range === undefined ? null : locate(name, range);
    },
    locate,
  };
};

const describeDeclared = (declared: DeclaredPackage): string =>
  `\`${declared.name}@${declared.range}\`${
    declared.location.hoisted ? " (declared by the workspace root)" : ""
  }`;

const createProblem = (
  declared: DeclaredPackage,
  message: string,
  remediation: string
): Problem => ({
  evidence: {
    filePath: declared.location.filePath,
    line: declared.location.line,
    message,
  },
  remediation,
});

/** Beta releases must match exactly, so `=0.1.0` and `v0.1.0` are `0.1.0`. */
const normalizeDeclaredRange = (range: string): string =>
  range.trim().replace(EXACT_PREFIX_PATTERN, "");

const createUncomparableProblem = (declared: DeclaredPackage): Problem =>
  createProblem(
    declared,
    `${describeDeclared(declared)} isn't a semver range, so shadscan can't compare it.`,
    `Check that the installed \`${declared.name}\` version meets UI SDK's requirements; shadscan reads declared ranges only.`
  );

const checkUiSdkPair = (
  uiSdkReact: DeclaredPackage,
  uiSdkCore: DeclaredPackage | null,
  findings: Findings
): void => {
  if (!uiSdkCore) {
    findings.fails.push(
      createProblem(
        uiSdkReact,
        `${describeDeclared(uiSdkReact)} is declared without \`${CORE_PACKAGE}\`, its peer dependency.`,
        `Install \`${CORE_PACKAGE}@${uiSdkReact.range}\` next to \`${REACT_PACKAGE}\`.`
      )
    );
    return;
  }

  const uncomparable = [uiSdkReact, uiSdkCore].filter(
    (declared) => !isVersionRange(declared.range)
  );

  if (uncomparable.length > 0) {
    findings.advisories.push(...uncomparable.map(createUncomparableProblem));
    return;
  }

  if (
    normalizeDeclaredRange(uiSdkReact.range) !==
    normalizeDeclaredRange(uiSdkCore.range)
  ) {
    findings.fails.push(
      createProblem(
        uiSdkCore,
        `${describeDeclared(uiSdkCore)} doesn't match ${describeDeclared(uiSdkReact)}; during the beta both must be the same exact version.`,
        `Install \`${CORE_PACKAGE}@${uiSdkReact.range}\` next to \`${REACT_PACKAGE}\`, so the components and helpers share one copy.`
      )
    );
  }
};

/** D5: outside the manifest's range, the rules may not know the version. */
const checkSupportedRange = (
  project: ProjectDiscovery,
  uiSdkReact: DeclaredPackage,
  findings: Findings
): void => {
  if (project.uiSdk?.supported !== false) {
    return;
  }

  const { supportedRange } = getUiSdkManifest();

  findings.advisories.push(
    createProblem(
      uiSdkReact,
      `${describeDeclared(uiSdkReact)} is outside the UI SDK versions shadscan's rules support (\`${supportedRange}\`), so UI SDK findings may not match it.`,
      `Move \`${REACT_PACKAGE}\` and \`${CORE_PACKAGE}\` to a version in \`${supportedRange}\`, or update shadscan if a newer release supports \`${uiSdkReact.range}\`.`
    )
  );
};

/**
 * Fails a declared range that can't reach `minimumRange`. A range that can
 * (`^19.0.0` against 19.2.10) passes: the lockfile is a later refinement.
 */
const checkMinimum = (
  declared: DeclaredPackage | null,
  minimumRange: string,
  findings: Findings,
  failure: { message: string; remediation: string }
): void => {
  if (!declared) {
    return;
  }

  const reachable = versionRangesIntersect(declared.range, minimumRange);

  if (reachable === null) {
    findings.advisories.push(createUncomparableProblem(declared));
  } else if (!reachable) {
    findings.fails.push(
      createProblem(
        declared,
        `${describeDeclared(declared)} ${failure.message}`,
        failure.remediation
      )
    );
  }
};

const checkReact = (
  project: ProjectDiscovery,
  packages: PackageReader,
  findings: Findings
): void => {
  for (const name of REACT_RUNTIME_PACKAGES) {
    checkMinimum(packages.find(name), MINIMUM_REACT_RANGE, findings, {
      message: "is below React 19, which UI SDK requires.",
      remediation: `Upgrade \`${name}\` to 19 or newer.`,
    });
  }

  // `@types/react` matters only where TypeScript compiles the app.
  if (project.paths.tsconfig) {
    checkMinimum(
      packages.find(TYPES_REACT_PACKAGE),
      MINIMUM_TYPES_REACT_RANGE,
      findings,
      {
        message: `is below ${MINIMUM_TYPES_REACT_VERSION}, the oldest version UI SDK's types support.`,
        remediation: `Upgrade \`${TYPES_REACT_PACKAGE}\` to ${MINIMUM_TYPES_REACT_VERSION} or newer.`,
      }
    );
  }
};

const toResult = (
  status: "advisory" | "fail",
  problems: readonly Problem[]
): AuditRuleResult => ({
  ...(status === "advisory" ? { confidence: "low" as const } : {}),
  evidence: problems.map((item) => item.evidence),
  remediation: [...new Set(problems.map((item) => item.remediation))].join(" "),
  status,
});

const uiSdkPackagesAlignedRule: AuditRule = {
  adapters: ["core"],
  category: "foundation",
  confidence: "low",
  description:
    "Checks that UI SDK apps declare @ui-sdk/react and @ui-sdk/core at the same version, with React 19 and, under TypeScript, @types/react 19.2.10 or newer.",
  id: "ui-sdk-packages-aligned",
  maxScore: 3,
  requires: "ui-sdk",
  run: async ({ project }) => {
    const reactVersion = project.uiSdk?.reactVersion ?? null;

    if (!isUiSdkProject(project) || reactVersion === null) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const packages = createPackageReader(
      project,
      await readManifestTexts(project)
    );
    const coreVersion = project.uiSdk?.coreVersion ?? null;
    const uiSdkReact = packages.locate(REACT_PACKAGE, reactVersion);
    const uiSdkCore =
      coreVersion === null ? null : packages.locate(CORE_PACKAGE, coreVersion);
    const findings: Findings = { advisories: [], fails: [] };

    checkUiSdkPair(uiSdkReact, uiSdkCore, findings);
    checkSupportedRange(project, uiSdkReact, findings);
    checkReact(project, packages, findings);

    if (findings.fails.length > 0) {
      return toResult("fail", findings.fails);
    }

    if (findings.advisories.length > 0) {
      return toResult("advisory", findings.advisories);
    }

    return pass(
      `${describeDeclared(uiSdkReact)} and \`${CORE_PACKAGE}\` are declared at the same version, with React 19 or newer.`,
      uiSdkReact.location.filePath,
      uiSdkReact.location.line
    );
  },
  severity: "error",
  title: "UI SDK packages are aligned",
};

export { uiSdkPackagesAlignedRule };
