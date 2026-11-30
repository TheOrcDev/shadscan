import { afterEach, describe, expect, it, vi } from "vitest";
import { scanWorkspace } from "../src/scan-workspace";
import { discoverWorkspace } from "../src/workspace";
import {
  cleanupWorkspaceFixtures,
  createWorkspaceFixture,
} from "./workspace-fixture";

const discoverProjectCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("../src/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/discovery")>();

  return {
    ...actual,
    discoverProject: (...args: Parameters<typeof actual.discoverProject>) => {
      discoverProjectCalls.count += 1;
      return actual.discoverProject(...args);
    },
  };
});

afterEach(async () => {
  discoverProjectCalls.count = 0;
  await cleanupWorkspaceFixtures();
});

describe("workspace scan discovery", () => {
  it("discovers each package once and reuses it for the audit", async () => {
    const rootDir = await createWorkspaceFixture({
      packages: [
        { path: "apps/web", preset: "next" },
        { path: "apps/admin", preset: "vite" },
        { path: "packages/ui", preset: "library" },
      ],
    });
    const workspace = await discoverWorkspace(rootDir);
    const packageCount = workspace.projects.length + workspace.skipped.length;
    discoverProjectCalls.count = 0;

    const report = await scanWorkspace(rootDir);

    expect(report.workspace?.projects).toHaveLength(3);
    expect(discoverProjectCalls.count).toBe(packageCount);
  });
});
