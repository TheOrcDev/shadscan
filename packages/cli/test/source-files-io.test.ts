import { rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsSpies = vi.hoisted(() => ({
  inFlightReads: 0,
  maxInFlightReads: 0,
  realpathCalls: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();

  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      fsSpies.inFlightReads += 1;
      fsSpies.maxInFlightReads = Math.max(
        fsSpies.maxInFlightReads,
        fsSpies.inFlightReads
      );

      try {
        // Yield so concurrent reads can overlap observably.
        await new Promise((resolve) => setTimeout(resolve, 1));
        return await actual.readFile(...args);
      } finally {
        fsSpies.inFlightReads -= 1;
      }
    },
    realpath: (...args: Parameters<typeof actual.realpath>) => {
      fsSpies.realpathCalls.push(String(args[0]));
      return actual.realpath(...args);
    },
  };
});

const { discoverProject } = await import("../src/discovery");
const { findFiles, getProjectSourceFiles } = await import(
  "../src/rules/source-files"
);
const { compareCodeUnits } = await import("../src/deterministic-order");
const { createRuleFixture } = await import("./rule-fixture");

const cleanupPaths: string[] = [];
const FILE_COUNT = 40;

afterEach(async () => {
  for (const cleanupPath of cleanupPaths.splice(0)) {
    await rm(cleanupPath, { force: true, recursive: true });
  }
});

describe("project source loading I/O", () => {
  it("canonicalizes the root once and reads with bounded concurrency in sorted order", async () => {
    const fixture = await createRuleFixture();
    cleanupPaths.push(fixture.rootDir);
    const names = Array.from(
      { length: FILE_COUNT },
      (_, index) => `components/item-${String(index).padStart(2, "0")}.tsx`
    ).reverse();

    for (const name of names) {
      await fixture.write(name, `export const Item = "${name}";\n`);
    }

    const project = await discoverProject(fixture.rootDir);
    fsSpies.realpathCalls.length = 0;
    fsSpies.maxInFlightReads = 0;

    const files = await getProjectSourceFiles(project);
    const relativePaths = files.map((file) =>
      path.relative(fixture.rootDir, file.path).split(path.sep).join("/")
    );

    expect(relativePaths).toEqual([...names].sort(compareCodeUnits));
    for (const file of files) {
      expect(file.content).toContain(path.basename(file.path));
    }
    expect(
      fsSpies.realpathCalls.filter(
        (calledPath) => calledPath === project.rootDir
      )
    ).toHaveLength(1);
    expect(fsSpies.maxInFlightReads).toBeGreaterThan(1);
    expect(fsSpies.maxInFlightReads).toBeLessThanOrEqual(16);
  });

  it("keeps findFiles and source output sorted across validation batches", async () => {
    const fixture = await createRuleFixture();
    cleanupPaths.push(fixture.rootDir);

    for (let index = 0; index < FILE_COUNT; index += 1) {
      await fixture.write(
        `components/file-${String(index).padStart(2, "0")}.tsx`,
        "export const File = 1;\n"
      );
    }

    const project = await discoverProject(fixture.rootDir);
    const files = await getProjectSourceFiles(project);
    const matched = await findFiles(fixture.rootDir, ["components/*.tsx"]);

    expect(files).toHaveLength(FILE_COUNT);
    expect(matched).toEqual(files.map((file) => file.path));
    expect(matched).toEqual([...matched].sort(compareCodeUnits));
    expect(project.sourceCoverage).toBe("complete");
  });
});
