/**
 * A small, prerelease-aware semver comparator for UI SDK version checks.
 *
 * The CLI has no semver dependency, and the rules only need two questions
 * answered: does a version satisfy the manifest's supported range, and does a
 * project's declared range overlap it. Ranges are modelled as intervals by
 * semver precedence. npm's rule that a range only matches prereleases on the
 * tuple it names is not modelled: the supported range is a prerelease line, so
 * a declared range only overlaps it when it names a version on that line.
 */

interface SemverVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: readonly (number | string)[];
}

interface Bound {
  inclusive: boolean;
  version: SemverVersion;
}

/** `null` bounds are unbounded. */
interface VersionInterval {
  lower: Bound | null;
  upper: Bound | null;
}

const VERSION_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;
const PARTIAL_VERSION_PATTERN =
  /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/;
const COMPARATOR_PATTERN = /^(<=|>=|<|>|=|\^|~)?\s*(.+)$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;
const WHITESPACE_PATTERN = /\s+/;
const OPERATOR_SPACING_PATTERN = /(<=|>=|<|>|=|\^|~)\s+/g;
const WILDCARD_PATTERN = /^[xX*]$/;

const parseVersion = (value: string): SemverVersion | null => {
  const match = VERSION_PATTERN.exec(value.trim());

  if (!match) {
    return null;
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]
      ? match[4]
          .split(".")
          .map((identifier) =>
            NUMERIC_IDENTIFIER_PATTERN.test(identifier)
              ? Number(identifier)
              : identifier
          )
      : [],
  };
};

const compareIdentifiers = (
  left: number | string,
  right: number | string
): number => {
  if (typeof left === "number" && typeof right === "number") {
    return Math.sign(left - right);
  }

  // Numeric identifiers always have lower precedence than alphanumeric ones.
  if (typeof left === "number") {
    return -1;
  }

  if (typeof right === "number") {
    return 1;
  }

  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

const comparePrerelease = (
  left: SemverVersion["prerelease"],
  right: SemverVersion["prerelease"]
): number => {
  // A version without a prerelease outranks every prerelease of its tuple.
  if (left.length === 0 || right.length === 0) {
    return Math.sign(right.length - left.length);
  }

  const length = Math.min(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const order = compareIdentifiers(
      left[index] as number | string,
      right[index] as number | string
    );

    if (order !== 0) {
      return order;
    }
  }

  return Math.sign(left.length - right.length);
};

const compareVersions = (left: SemverVersion, right: SemverVersion): number =>
  Math.sign(left.major - right.major) ||
  Math.sign(left.minor - right.minor) ||
  Math.sign(left.patch - right.patch) ||
  comparePrerelease(left.prerelease, right.prerelease);

/** The lowest version of a tuple, below all of its prereleases (`1.2.3-0`). */
const lowestOf = (
  major: number,
  minor: number,
  patch: number
): SemverVersion => ({ major, minor, patch, prerelease: [0] });

const ANY_VERSION: VersionInterval = { lower: null, upper: null };

const exactly = (version: SemverVersion): VersionInterval => ({
  lower: { inclusive: true, version },
  upper: { inclusive: true, version },
});

const halfOpen = (
  lower: SemverVersion,
  upper: SemverVersion
): VersionInterval => ({
  lower: { inclusive: true, version: lower },
  upper: { inclusive: false, version: upper },
});

const caretUpper = (version: SemverVersion): SemverVersion => {
  if (version.major > 0) {
    return lowestOf(version.major + 1, 0, 0);
  }

  if (version.minor > 0) {
    return lowestOf(0, version.minor + 1, 0);
  }

  return lowestOf(0, 0, version.patch + 1);
};

const fromOperator = (
  operator: string,
  version: SemverVersion
): VersionInterval => {
  switch (operator) {
    case ">=":
      return { lower: { inclusive: true, version }, upper: null };
    case ">":
      return { lower: { inclusive: false, version }, upper: null };
    case "<=":
      return { lower: null, upper: { inclusive: true, version } };
    case "<":
      return { lower: null, upper: { inclusive: false, version } };
    case "^":
      return halfOpen(version, caretUpper(version));
    case "~":
      return halfOpen(version, lowestOf(version.major, version.minor + 1, 0));
    default:
      return exactly(version);
  }
};

const parseNumericPart = (part: string | undefined): number | null =>
  part === undefined || WILDCARD_PATTERN.test(part) ? null : Number(part);

/**
 * A partial version (`1`, `1.2`, `1.x`, `*`) is a range of its own, and
 * operators widen or narrow it the way npm does. Returns `undefined` when the
 * text isn't a partial version.
 */
const fromPartial = (
  operator: string,
  value: string
): VersionInterval | null | undefined => {
  const match = PARTIAL_VERSION_PATTERN.exec(value);

  if (!match) {
    return;
  }

  const major = parseNumericPart(match[1]);
  const minor = major === null ? null : parseNumericPart(match[2]);

  if (major === null) {
    // `*`, `x`: every version, except an empty `<*` or `>*`.
    return operator === "<" || operator === ">" ? null : ANY_VERSION;
  }

  const lower = { major, minor: minor ?? 0, patch: 0, prerelease: [] };
  const next =
    minor === null
      ? { major: major + 1, minor: 0, patch: 0, prerelease: [] }
      : { major, minor: minor + 1, patch: 0, prerelease: [] };
  const upper = lowestOf(next.major, next.minor, 0);

  switch (operator) {
    case ">=":
      return { lower: { inclusive: true, version: lower }, upper: null };
    case ">":
      return { lower: { inclusive: true, version: next }, upper: null };
    case "<=":
      return { lower: null, upper: { inclusive: false, version: upper } };
    case "<":
      return {
        lower: null,
        upper: { inclusive: false, version: lowestOf(major, lower.minor, 0) },
      };
    case "^":
      return halfOpen(lower, major > 0 ? lowestOf(major + 1, 0, 0) : upper);
    default:
      return halfOpen(lower, upper);
  }
};

/** Returns `null` for an empty interval and `undefined` for unparsable text. */
const parseComparator = (
  comparator: string
): VersionInterval | null | undefined => {
  const match = COMPARATOR_PATTERN.exec(comparator);

  if (!match) {
    return;
  }

  const operator = match[1] ?? "=";
  const value = match[2] as string;
  const version = parseVersion(value);

  return version
    ? fromOperator(operator, version)
    : fromPartial(operator, value);
};

const maxLower = (left: Bound | null, right: Bound | null): Bound | null => {
  if (!(left && right)) {
    return left ?? right;
  }

  const order = compareVersions(left.version, right.version);

  if (order === 0) {
    return left.inclusive ? right : left;
  }

  return order > 0 ? left : right;
};

const minUpper = (left: Bound | null, right: Bound | null): Bound | null => {
  if (!(left && right)) {
    return left ?? right;
  }

  const order = compareVersions(left.version, right.version);

  if (order === 0) {
    return left.inclusive ? right : left;
  }

  return order < 0 ? left : right;
};

const isEmpty = ({ lower, upper }: VersionInterval): boolean => {
  if (!(lower && upper)) {
    return false;
  }

  const order = compareVersions(lower.version, upper.version);

  return order > 0 || (order === 0 && !(lower.inclusive && upper.inclusive));
};

const intersect = (
  left: VersionInterval,
  right: VersionInterval
): VersionInterval | null => {
  const interval = {
    lower: maxLower(left.lower, right.lower),
    upper: minUpper(left.upper, right.upper),
  };

  return isEmpty(interval) ? null : interval;
};

/** One `||` alternative: comparators joined by spaces, or a hyphen range. */
const parseComparatorSet = (
  set: string
): VersionInterval | null | undefined => {
  const trimmed = set.trim();
  const hyphen = trimmed.split(" - ");

  if (hyphen.length === 2) {
    const lower = parseComparator(`>=${hyphen[0]}`);
    const upper = parseComparator(`<=${hyphen[1]}`);

    return lower === undefined || upper === undefined
      ? undefined
      : lower && upper && intersect(lower, upper);
  }

  const comparators = trimmed
    .replaceAll(OPERATOR_SPACING_PATTERN, "$1")
    .split(WHITESPACE_PATTERN)
    .filter(Boolean);
  let interval: VersionInterval | null = ANY_VERSION;

  for (const comparator of comparators) {
    const next = parseComparator(comparator);

    if (next === undefined) {
      return;
    }

    interval = interval && next && intersect(interval, next);
  }

  return interval;
};

/**
 * Parses a semver range into its non-empty `||` alternatives. Returns `null`
 * when the text isn't a semver range (`workspace:*`, `latest`, `catalog:`, a
 * git or file URL).
 */
const parseVersionRange = (range: string): VersionInterval[] | null => {
  const intervals: VersionInterval[] = [];

  for (const set of range.split("||")) {
    const interval = parseComparatorSet(set);

    if (interval === undefined) {
      return null;
    }

    if (interval) {
      intervals.push(interval);
    }
  }

  return intervals;
};

const contains = (
  { lower, upper }: VersionInterval,
  version: SemverVersion
): boolean => {
  const aboveLower =
    !lower ||
    compareVersions(version, lower.version) > (lower.inclusive ? -1 : 0);
  const belowUpper =
    !upper ||
    compareVersions(version, upper.version) < (upper.inclusive ? 1 : 0);

  return aboveLower && belowUpper;
};

/** Whether an exact version satisfies a semver range. */
const satisfiesVersionRange = (version: string, range: string): boolean => {
  const parsedVersion = parseVersion(version);
  const intervals = parseVersionRange(range);

  return Boolean(
    parsedVersion &&
      intervals?.some((interval) => contains(interval, parsedVersion))
  );
};

/**
 * Whether two ranges share at least one version. Returns `null` when either
 * isn't a semver range, so the caller decides what an unknown range means.
 */
const versionRangesIntersect = (
  left: string,
  right: string
): boolean | null => {
  const leftIntervals = parseVersionRange(left);
  const rightIntervals = parseVersionRange(right);

  if (!(leftIntervals && rightIntervals)) {
    return null;
  }

  return leftIntervals.some((leftInterval) =>
    rightIntervals.some(
      (rightInterval) => intersect(leftInterval, rightInterval) !== null
    )
  );
};

/**
 * Whether a declared version is a semver range at all. `workspace:*`,
 * `catalog:`, `latest`, aliases and URLs aren't, so they can't be compared.
 */
const isVersionRange = (range: string): boolean =>
  parseVersionRange(range) !== null;

export { isVersionRange, satisfiesVersionRange, versionRangesIntersect };
