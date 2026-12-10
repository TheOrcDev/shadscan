import { discoverProject } from "../src/discovery";
import { getUiSdkIndex, type UiSdkIndex } from "../src/ui-sdk/index";
import {
  type JsonValue,
  toUiSdkIndexJson,
} from "../src/ui-sdk/project-index/serialize";
import {
  createRuleFixture,
  createUiSdkFixture,
  type RuleFixture,
  type UiSdkFixtureOptions,
} from "./rule-fixture";

const fixtures: RuleFixture[] = [];

/** A UI SDK fixture (`createUiSdkFixture`) with the given files written. */
const createIndexFixture = async (
  files: Record<string, string>,
  options?: UiSdkFixtureOptions
): Promise<RuleFixture> => {
  const fixture = await createUiSdkFixture(options);
  fixtures.push(fixture);

  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }

  return fixture;
};

/** A plain React fixture without UI SDK, for the not-applicable cases. */
const createPlainFixture = async (
  files: Record<string, string>
): Promise<RuleFixture> => {
  const fixture = await createRuleFixture();
  fixtures.push(fixture);

  for (const [filePath, content] of Object.entries(files)) {
    await fixture.write(filePath, content);
  }

  return fixture;
};

const indexProject = async (
  rootDir: string,
  filesystemRoot: string = rootDir
): Promise<UiSdkIndex> => {
  const project = await discoverProject(rootDir, { filesystemRoot });
  return getUiSdkIndex(project, filesystemRoot);
};

/** Indexes a fixture and returns the index's JSON form, for assertions. */
const indexJson = async (
  rootDir: string,
  filesystemRoot?: string
): Promise<Record<string, JsonValue>> =>
  toUiSdkIndexJson(await indexProject(rootDir, filesystemRoot)) as Record<
    string,
    JsonValue
  >;

const cleanupIndexFixtures = async (): Promise<void> => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.cleanup()));
};

export {
  cleanupIndexFixtures,
  createIndexFixture,
  createPlainFixture,
  indexJson,
  indexProject,
};
