import type { UiSdkIndex, UiSdkPlacedElement } from "./project-index/types";

const REACT_PACKAGE = "@ui-sdk/react";

/**
 * Files that use `@ui-sdk/react` itself, so a file that imports only another
 * binding (`@ui-sdk/solid`, `@ui-sdk/vue`) isn't checked as a React one.
 */
const getReactUiSdkFiles = (index: UiSdkIndex): Set<string> =>
  new Set(
    index.imports
      .filter((entry) => entry.packageName === REACT_PACKAGE)
      .map((entry) => entry.file)
  );

/**
 * Whether a native control or link belongs to React UI SDK code: its file
 * imports `@ui-sdk/react`, or a UI SDK file mounts it.
 */
const isInReactUiSdkFile = (
  element: UiSdkPlacedElement & {
    readonly origin: "imports-ui-sdk" | "rendered";
  },
  reactFiles: ReadonlySet<string>
): boolean => element.origin === "rendered" || reactFiles.has(element.file);

export { getReactUiSdkFiles, isInReactUiSdkFile };
