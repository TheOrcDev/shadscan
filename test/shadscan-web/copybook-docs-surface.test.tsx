import { readFileSync } from "node:fs";
import { isDefinition, render, toText } from "@copybook/core";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  DocsCodeBlock,
  type DocsCodeBlockProps,
} from "@/app/docs/docs-code-block";
import DocsPage from "@/app/docs/page";
import {
  CodeBlockCommand,
  type CodeBlockCommandProps,
} from "@/components/code-block-command";
import { AGENT_AUDIT_PROMPT } from "@/lib/agent-prompt";
import { PACKAGE_MANAGERS } from "@/lib/copybook/cli";
import {
  githubAction,
  playwrightInstall,
  skillsAdd,
} from "@/lib/copybook/docs";
import {
  preCommitAgentPrompt,
  preCommitProjectRule,
} from "@/lib/copybook/prompts/pre-commit";

interface TabStrings {
  bun: string;
  npm: string;
  pnpm: string;
  yarn: string;
}

interface DocsFixture {
  cli: {
    agentPrompt: TabStrings;
    applyCodex: TabStrings;
    category: TabStrings;
    checkUiAutomation: TabStrings;
    checkUiLocal: TabStrings;
    failUnder: TabStrings;
    header: TabStrings;
    json: TabStrings;
    scanDirectory: TabStrings;
    setupPreCommitDryRun: TabStrings;
    setupPreCommitYes: TabStrings;
    usagePrompt: TabStrings;
  };
  githubActionWorkflow: string;
  mcpAdd: string;
  playwrightInstall: string;
  preCommitAgentPrompt: string;
  preCommitProjectRule: string;
  skillsAdd: TabStrings;
}

const FIXTURE_ACTION_VERSION_LINE = "version: 0.18.0";

const readFixture = (): DocsFixture =>
  JSON.parse(
    readFileSync(
      new URL("fixtures/docs-surfaces.v2.json", import.meta.url),
      "utf8"
    )
  ) as DocsFixture;

const readCliPackageVersion = (): string =>
  (
    JSON.parse(
      readFileSync(
        new URL("../../packages/cli/package.json", import.meta.url),
        "utf8"
      )
    ) as { version: string }
  ).version;

const collectElements = (node: ReactNode, results: ReactElement[] = []) => {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, results);
    }
    return results;
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return results;
  }

  results.push(node);
  if (node.props.children !== undefined) {
    collectElements(node.props.children, results);
  }
  return results;
};

describe("docs page Copybook surfaces", () => {
  it("renders every command, prompt, and workflow byte-identically to the v2 fixture", () => {
    // v2 is the canonical spelling per package manager (decision D2, slice 5).
    // Update it in the PR that intentionally changes this copy.
    const fixture = readFixture();
    const elements = collectElements(DocsPage());

    const commandBlocks = elements
      .filter(
        (element): element is ReactElement<CodeBlockCommandProps> =>
          element.type === CodeBlockCommand
      )
      .map((element) => ({
        bun: element.props.bun,
        npm: element.props.npm,
        pnpm: element.props.pnpm,
        yarn: element.props.yarn,
      }));

    expect(commandBlocks).toEqual([
      fixture.cli.header,
      fixture.cli.usagePrompt,
      fixture.cli.scanDirectory,
      fixture.cli.checkUiLocal,
      fixture.cli.checkUiAutomation,
      fixture.cli.agentPrompt,
      fixture.cli.applyCodex,
      fixture.cli.json,
      fixture.cli.failUnder,
      fixture.cli.category,
      fixture.cli.setupPreCommitDryRun,
      fixture.cli.setupPreCommitYes,
      fixture.skillsAdd,
    ]);

    const codeBlocksByLabel = new Map<string, string>();
    for (const element of elements) {
      if (element.type === DocsCodeBlock) {
        const props = element.props as DocsCodeBlockProps;
        codeBlocksByLabel.set(props.label, props.code);
      }
    }

    // Substitute the CLI package version (matching scripts/verify-version-pins.mjs)
    // so routine CLI releases only bump lib/copybook/docs.ts and run
    // `pnpm copybook:snapshot`, without hand-editing this v2 fixture.
    expect(fixture.githubActionWorkflow).toContain(FIXTURE_ACTION_VERSION_LINE);
    const expectedGithubActionWorkflow = fixture.githubActionWorkflow.replace(
      FIXTURE_ACTION_VERSION_LINE,
      `version: ${readCliPackageVersion()}`
    );

    expect(codeBlocksByLabel.get("Prompt")).toBe(AGENT_AUDIT_PROMPT);
    expect(codeBlocksByLabel.get("Browser install")).toBe(
      fixture.playwrightInstall
    );
    expect(codeBlocksByLabel.get(".github/workflows/shadscan.yml")).toBe(
      expectedGithubActionWorkflow
    );
    expect(codeBlocksByLabel.get("Agent prompt")).toBe(
      fixture.preCommitAgentPrompt
    );
    expect(codeBlocksByLabel.get("Claude Code")).toBe(fixture.mcpAdd);
    expect(codeBlocksByLabel.get("AGENTS.md")).toBe(
      fixture.preCommitProjectRule
    );
  });

  it("exports valid docs Copybook definitions for every package manager", () => {
    const definitions = [
      skillsAdd,
      playwrightInstall,
      githubAction,
      preCommitAgentPrompt,
      preCommitProjectRule,
    ];
    for (const definition of definitions) {
      expect(isDefinition(definition)).toBe(true);
      expect(definition.placements).toEqual(["site/docs"]);
    }

    for (const packageManager of PACKAGE_MANAGERS) {
      const rendered = toText(render(skillsAdd, { packageManager }));
      expect(rendered).toContain("skills add TheOrcDev/skills");
      expect(rendered).not.toContain("undefined");
    }
  });
});
