import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_NAME = "@shadscan/cli";
const PUBLIC_REGISTRY = "https://registry.npmjs.org/";
const REPOSITORY_URL = "git+https://github.com/TheOrcDev/shadscan.git";
const PUBLIC_HOMEPAGE_URL = "https://www.shadscan.com/docs";
const SUPPORT_EMAIL = "orc@orcdev.com";
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const UNPUBLISHED_COPY_PATTERN = /not published yet/i;
const RELEASE_HEADING_PATTERN = /^## (\d+\.\d+\.\d+[^\s]*) - /gm;
const FORBIDDEN_LIFECYCLE_SCRIPTS = ["install", "postinstall", "preinstall"];
const COMMANDER_RUNTIME_IMPORT_PATTERN = /^import .* from ["']commander["'];$/m;
const PUBLISHED_SOURCE_MAPS = ["cli.js.map", "index.js.map"];

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageDirectory = path.resolve(scriptDirectory, "..");
const manifestPath = path.join(packageDirectory, "package.json");

const getOptionValue = (optionName) => {
  const optionIndex = process.argv.indexOf(optionName);

  if (optionIndex === -1) {
    return null;
  }

  const value = process.argv[optionIndex + 1];
  assert.ok(value, `Expected a value after ${optionName}.`);
  return value;
};

const getReleaseTag = () => {
  const tag = getOptionValue("--tag");

  if (tag === null) {
    return null;
  }

  assert.ok(tag === "latest" || tag === "next", "Expected --tag latest|next.");
  return tag;
};

const main = async () => {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const releaseTag = getReleaseTag();
  const gitTag = getOptionValue("--git-tag");
  const isPrerelease = manifest.version.includes("-");

  assert.equal(manifest.name, PACKAGE_NAME, "Unexpected npm package name.");
  assert.match(
    manifest.version,
    SEMVER_PATTERN,
    "Version must be valid semver."
  );
  assert.equal(manifest.license, "MIT", "The package license must remain MIT.");
  assert.equal(
    manifest.private,
    undefined,
    "The CLI package must be publishable."
  );
  assert.deepEqual(manifest.bin, { shadscan: "dist/cli.js" });
  assert.ok(manifest.files.includes("dist"), "The tarball must include dist.");
  assert.ok(
    manifest.files.includes("LICENSE"),
    "The tarball must include LICENSE."
  );
  assert.ok(
    manifest.files.includes("README.md"),
    "The tarball must include README."
  );
  assert.equal(manifest.publishConfig?.access, "public");
  assert.equal(manifest.publishConfig?.registry, PUBLIC_REGISTRY);
  assert.equal(manifest.homepage, PUBLIC_HOMEPAGE_URL);
  assert.equal(manifest.bugs?.email, SUPPORT_EMAIL);
  assert.equal(manifest.bugs?.url, undefined);
  assert.equal(manifest.repository?.url, REPOSITORY_URL);
  // Commander 15 (bundled into dist) requires Node.js 22.12, and the
  // packed-CLI CI matrix tests exactly that floor. Changing it is a
  // breaking release-contract change that must update the matrix and docs.
  assert.equal(
    manifest.engines?.node,
    ">=22.12.0",
    "The package must preserve its tested Node.js 22.12 compatibility floor."
  );

  for (const scriptName of FORBIDDEN_LIFECYCLE_SCRIPTS) {
    assert.equal(
      manifest.scripts?.[scriptName],
      undefined,
      `Do not publish a ${scriptName} lifecycle script.`
    );
  }

  assert.equal(
    manifest.dependencies?.commander,
    undefined,
    "Commander must stay bundled instead of becoming a consumer dependency."
  );

  for (const [dependencyName, dependencyVersion] of Object.entries(
    manifest.dependencies ?? {}
  )) {
    assert.ok(
      !String(dependencyVersion).startsWith("workspace:"),
      `${dependencyName} cannot use a workspace version in the published package.`
    );
  }

  if (releaseTag === "latest") {
    assert.equal(isPrerelease, false, "latest cannot point to a prerelease.");
  }

  if (releaseTag === "next") {
    assert.equal(isPrerelease, true, "next must publish a prerelease version.");
  }

  if (gitTag) {
    assert.equal(
      gitTag,
      `v${manifest.version}`,
      "The Git tag must match the package version."
    );

    const repositoryRoot = path.resolve(packageDirectory, "../..");
    const changelog = await readFile(
      path.join(repositoryRoot, "CHANGELOG.md"),
      "utf8"
    );
    const packageReadme = await readFile(
      path.join(packageDirectory, "README.md"),
      "utf8"
    );
    assert.ok(
      changelog.includes(`## ${manifest.version}`),
      "The changelog must contain the release version."
    );

    // The previous release must already be tagged. Publishing has repeatedly
    // run ahead of tagging, which leaves no commit to diff a shipped version
    // against; catching it here costs nothing and the tag is trivial to add.
    const releasedVersions = [...changelog.matchAll(RELEASE_HEADING_PATTERN)]
      .map((match) => match[1])
      .filter((version) => version !== manifest.version);
    const previousVersion = releasedVersions[0];

    if (previousVersion) {
      const existingTags = execFileSync(
        "git",
        ["tag", "--list", `v${previousVersion}`],
        { cwd: repositoryRoot, encoding: "utf8" }
      ).trim();

      assert.ok(
        existingTags !== "",
        `The previous release ${previousVersion} has no v${previousVersion} Git tag. Tag it before publishing ${manifest.version}: git tag -a v${previousVersion} <commit> -m "shadscan ${previousVersion}" && git push origin v${previousVersion}`
      );
    }
    assert.doesNotMatch(
      packageReadme,
      UNPUBLISHED_COPY_PATTERN,
      "The published README cannot claim the package is unpublished."
    );
  }

  await access(path.join(packageDirectory, "LICENSE"));
  const cliSource = await readFile(
    path.join(packageDirectory, "dist", "cli.js"),
    "utf8"
  );
  assert.ok(
    cliSource.startsWith("#!/usr/bin/env node\n"),
    "The packaged CLI must start with the Node.js shebang."
  );
  assert.doesNotMatch(
    cliSource,
    COMMANDER_RUNTIME_IMPORT_PATTERN,
    "The packaged CLI must not import Commander at runtime."
  );

  for (const sourceMapName of PUBLISHED_SOURCE_MAPS) {
    const sourceMap = JSON.parse(
      await readFile(path.join(packageDirectory, "dist", sourceMapName), "utf8")
    );
    assert.equal(
      Object.hasOwn(sourceMap, "sourcesContent"),
      false,
      `${sourceMapName} must not embed original source content.`
    );
  }

  process.stdout.write(
    `shadscan ${manifest.version} is ready for the${releaseTag ? ` ${releaseTag}` : ""} release path.\n`
  );
};

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Release check failed: ${message}\n`);
  process.exitCode = 1;
}
