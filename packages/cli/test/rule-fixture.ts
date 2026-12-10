import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AuditFinding, AuditRule } from "../src/audit";
import { runAudit } from "../src/audit";

interface RuleFixture {
  cleanup: () => Promise<void>;
  rootDir: string;
  write: (filePath: string, content: string) => Promise<void>;
}

const createFixtureWithPackageJson = async (
  tempDirPrefix: string,
  packageJson: Record<string, unknown>
): Promise<RuleFixture> => {
  const rootDir = await mkdtemp(path.join(tmpdir(), tempDirPrefix));

  const write = async (filePath: string, content: string): Promise<void> => {
    const absolutePath = path.join(rootDir, filePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, content);
  };

  await write("package.json", `${JSON.stringify(packageJson, null, 2)}\n`);

  return {
    cleanup: async () => {
      await rm(rootDir, { force: true, recursive: true });
    },
    rootDir,
    write,
  };
};

const createRuleFixture = async (
  dependencies: Record<string, string> = { react: "19.2.4" }
): Promise<RuleFixture> =>
  createFixtureWithPackageJson("shadscan-expanded-rule-", {
    dependencies,
    name: "expanded-rule-fixture",
  });

/** The `@ui-sdk/react` and `@ui-sdk/core` release the UI SDK plan targets. */
const DEFAULT_UI_SDK_VERSION = "0.1.0-beta.24";
const UI_SDK_FIXTURE_REACT_VERSION = "19.2.4";
const UI_SDK_FIXTURE_TYPES_REACT_VERSION = "19.2.10";

interface UiSdkFixtureOptions {
  /** Extra or overriding dependencies, such as `next` or `vite`. */
  dependencies?: Record<string, string>;
  /** Adds `@types/react` as a devDependency. */
  typesReact?: boolean;
  /** The version both UI SDK packages are declared at. */
  version?: string;
}

/**
 * A React 19 app that declares `@ui-sdk/react` and `@ui-sdk/core` at the same
 * version and has no `components.json`: the starting point for UI SDK rule
 * tests.
 */
const createUiSdkFixture = async ({
  dependencies = {},
  typesReact = false,
  version = DEFAULT_UI_SDK_VERSION,
}: UiSdkFixtureOptions = {}): Promise<RuleFixture> =>
  createFixtureWithPackageJson("shadscan-ui-sdk-", {
    dependencies: {
      "@ui-sdk/core": version,
      "@ui-sdk/react": version,
      react: UI_SDK_FIXTURE_REACT_VERSION,
      "react-dom": UI_SDK_FIXTURE_REACT_VERSION,
      ...dependencies,
    },
    ...(typesReact
      ? {
          devDependencies: {
            "@types/react": UI_SDK_FIXTURE_TYPES_REACT_VERSION,
          },
        }
      : {}),
    name: "ui-sdk-fixture",
  });

const runRule = async (
  rootDir: string,
  rule: AuditRule
): Promise<AuditFinding> => {
  const report = await runAudit(rootDir, { rules: [rule] });
  const finding = report.findings[0];

  if (!finding) {
    throw new Error(`Rule ${rule.id} did not produce a finding.`);
  }

  return finding;
};

export type { RuleFixture, UiSdkFixtureOptions };
export {
  createRuleFixture,
  createUiSdkFixture,
  DEFAULT_UI_SDK_VERSION,
  runRule,
};
