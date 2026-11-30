const DEFAULT_MAX_CACHED_PATTERNS = 256;

/**
 * Memoizes regular expressions built from a dynamic name, such as an
 * identifier found in scanned source, so hot paths do not recompile the same
 * pattern on every call. The cache is bounded so a long-lived process (the
 * hosted worker) cannot grow it without limit. Only use it for patterns
 * without the `g` or `y` flag, whose `test` keeps no state between calls.
 */
const createNamePatternCache = (
  createPattern: (name: string) => RegExp,
  maxEntries = DEFAULT_MAX_CACHED_PATTERNS
): ((name: string) => RegExp) => {
  const patterns = new Map<string, RegExp>();

  return (name) => {
    const cachedPattern = patterns.get(name);

    if (cachedPattern) {
      return cachedPattern;
    }

    if (patterns.size >= maxEntries) {
      patterns.clear();
    }

    const pattern = createPattern(name);
    patterns.set(name, pattern);
    return pattern;
  };
};

export { createNamePatternCache };
