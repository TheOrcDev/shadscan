import path from "node:path";
import { compareCodeUnits } from "../../deterministic-order";
import type { UiSdkLocation } from "./types";

type PathApi = Pick<typeof path, "relative" | "sep">;

/**
 * A scanned file's path relative to the project root, with `/` separators on
 * every platform. `pathApi` is injectable so tests can check Windows paths.
 */
const toProjectPath = (
  rootDir: string,
  filePath: string,
  pathApi: PathApi = path
): string => pathApi.relative(rootDir, filePath).split(pathApi.sep).join("/");

const compareLocations = (left: UiSdkLocation, right: UiSdkLocation): number =>
  compareCodeUnits(left.file, right.file) ||
  left.line - right.line ||
  left.column - right.column;

/** Sorts in place by file, line and column, and returns the same array. */
const sortByLocation = <Record extends UiSdkLocation>(
  records: Record[]
): Record[] => records.sort(compareLocations);

const getLocationId = (location: UiSdkLocation): string =>
  `${location.file}:${location.line}:${location.column}`;

export type { PathApi };
export { compareLocations, getLocationId, sortByLocation, toProjectPath };
