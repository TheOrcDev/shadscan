import { readFileSync } from "node:fs";
import { render, toText } from "@copybook/core";
import { describe, expect, it } from "vitest";
import { cleanHandoff, handoff } from "../../copybook/definitions/cli-handoff";
import { ENGINE_VERSION } from "../../packages/cli/src/audit";
import { renderAgentPrompt } from "../../packages/cli/src/render-agent-prompt";
import {
  createPassingFinding,
  createPromptReport,
  FIXTURE_ENGINE_VERSION,
  pinEngineVersion,
} from "../../packages/cli/test/fixtures/prompt-report";

// The shadscan.cli.handoff snapshots are reviewed as the CLI's handoff text.
// These tests keep them honest: the definitions render exactly what the CLI
// prints for the fixture report, the clean snapshot really has no work items,
// and a release does not change them.

const DATA_BLOCK_PATTERN =
  /<shadscan-data format="application\/json">\n([\s\S]*)\n<\/shadscan-data>\n$/u;

interface HandoffData {
  engineVersion: string;
  verification: { shadscanCommand: string };
  workItems: unknown[];
}

const readData = (text: string): HandoffData => {
  const json = DATA_BLOCK_PATTERN.exec(text)?.[1];
  if (json === undefined) {
    throw new Error("The handoff has no trailing shadscan-data block.");
  }
  return JSON.parse(json) as HandoffData;
};

const readPackageJson = (url: URL) =>
  JSON.parse(readFileSync(url, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

describe("Copybook CLI handoff definitions", () => {
  it("render exactly what renderAgentPrompt prints for the fixture", () => {
    expect(toText(render(handoff))).toBe(
      renderAgentPrompt(pinEngineVersion(createPromptReport()))
    );
    expect(toText(render(cleanHandoff))).toBe(
      renderAgentPrompt(
        pinEngineVersion(createPromptReport([createPassingFinding()]))
      )
    );
  });

  it("cover a failing report and a clean report", () => {
    expect(readData(toText(render(handoff))).workItems.length).toBeGreaterThan(
      0
    );
    expect(readData(toText(render(cleanHandoff))).workItems).toEqual([]);
  });

  it("pin the engine version so a release does not rewrite the snapshots", () => {
    expect(FIXTURE_ENGINE_VERSION).not.toBe(ENGINE_VERSION);
    for (const definition of [handoff, cleanHandoff]) {
      const text = toText(render(definition));
      const data = readData(text);
      expect(data.engineVersion).toBe(FIXTURE_ENGINE_VERSION);
      expect(data.verification.shadscanCommand).toBe(
        `pnpm dlx @shadscan/cli@${FIXTURE_ENGINE_VERSION} --json`
      );
      expect(text).not.toContain(ENGINE_VERSION);
    }
  });

  // copybook bundles cli-handoff.ts with its packages left external, so the
  // CLI's audit module resolves them from the repository root. The root
  // devDependencies must match the CLI's runtime pins.
  it("installs the CLI dependencies Copybook needs at the CLI's versions", () => {
    const root = readPackageJson(
      new URL("../../package.json", import.meta.url)
    );
    const cli = readPackageJson(
      new URL("../../packages/cli/package.json", import.meta.url)
    );
    for (const name of ["jsonc-parser", "tinyglobby"]) {
      const cliVersion = cli.dependencies?.[name];
      expect(cliVersion, name).toEqual(expect.any(String));
      expect(root.devDependencies?.[name], name).toBe(cliVersion);
    }
  });
});
