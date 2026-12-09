import { writeFile } from "node:fs/promises";
import {
  buildUiSdkManifest,
  findStaleUiSdkManifest,
  renderUiSdkManifest,
  resolveUiSdkPackageRoots,
  UI_SDK_MANIFEST_LABEL,
  UI_SDK_MANIFEST_PATH,
} from "./ui-sdk-manifest-builder";

/**
 * Writes `src/ui-sdk/manifest.generated.json` from the `@ui-sdk/react` and
 * `@ui-sdk/core` devDependencies (never the network), so a bump of the pinned
 * version shows up as a readable diff. `--check` fails when it's stale.
 */
const main = async (): Promise<void> => {
  const manifest = await buildUiSdkManifest(resolveUiSdkPackageRoots());
  const expected = renderUiSdkManifest(manifest);

  if (process.argv.includes("--check")) {
    const stale = await findStaleUiSdkManifest(UI_SDK_MANIFEST_PATH, expected);

    if (stale) {
      process.stderr.write(`${stale}\n`);
      process.exitCode = 1;
    }

    return;
  }

  await writeFile(UI_SDK_MANIFEST_PATH, expected);
  process.stdout.write(
    `Wrote ${Object.keys(manifest.components).length} @ui-sdk/react@${manifest.version} components to ${UI_SDK_MANIFEST_LABEL}.\n`
  );
};

await main();
