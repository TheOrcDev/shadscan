import type { Node } from "typescript";
import { compareCodeUnits } from "../../deterministic-order";
import type { IndexedFile } from "./files";
import { compareLocations } from "./paths";
import { getNodePosition } from "./syntax";
import type { UiSdkBoundary, UiSdkBoundaryReason } from "./types";

const BOUNDARY_MESSAGES: Readonly<
  Record<UiSdkBoundaryReason, (subject: string) => string>
> = {
  "api-not-object-literal": (subject) =>
    `The api of primitive ${subject} doesn't return an object literal, so its methods can't be read.`,
  "bridge-options-unresolved": (subject) =>
    `The options passed to ${subject} aren't an object literal, so allow can't be read.`,
  "computed-part-name": (subject) =>
    `${subject} picks a UI SDK part at runtime, so the part can't be known statically.`,
  "primitive-config-unresolved": (subject) =>
    `The definition passed to ${subject} isn't an object literal, so the primitive can't be read.`,
  "primitive-outside-scan": (subject) =>
    `The primitive ${subject} is defined outside the scanned files.`,
  "primitive-unresolved": (subject) =>
    `The primitive passed to createParts (${subject}) couldn't be traced to a definePrimitive call.`,
  "slots-not-object-literal": (subject) =>
    `The slots of primitive ${subject} aren't an object literal of slot(...) calls, so they can't be read.`,
  "unknown-part": (subject) =>
    `${subject} isn't a part the UI SDK manifest lists for its entry.`,
  "unresolvable-spread": (subject) =>
    `A spread on ${subject} can't be read statically, so it may set any prop.`,
};

/** Collects boundaries; `list()` returns them sorted and de-duplicated. */
interface BoundaryCollector {
  readonly add: (
    file: IndexedFile,
    node: Node,
    reason: UiSdkBoundaryReason,
    subject: string
  ) => void;
  readonly list: () => UiSdkBoundary[];
}

const createBoundaryCollector = (): BoundaryCollector => {
  const boundaries = new Map<string, UiSdkBoundary>();

  return {
    add: (file, node, reason, subject) => {
      const position = getNodePosition(file.sourceFile, node);
      const boundary: UiSdkBoundary = {
        column: position.column,
        file: file.path,
        line: position.line,
        message: BOUNDARY_MESSAGES[reason](subject),
        reason,
        subject,
      };
      const key = JSON.stringify([
        boundary.file,
        boundary.line,
        boundary.column,
        reason,
        subject,
      ]);
      boundaries.set(key, boundary);
    },
    list: () =>
      [...boundaries.values()].sort(
        (left, right) =>
          compareLocations(left, right) ||
          compareCodeUnits(left.reason, right.reason) ||
          compareCodeUnits(left.subject, right.subject)
      ),
  };
};

export type { BoundaryCollector };
export { createBoundaryCollector };
