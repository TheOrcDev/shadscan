import { readFileSync } from "node:fs";
import { isValidElement } from "react";
import { describe, expect, it } from "vitest";
import {
  CodeBlockCommand,
  type CodeBlockCommandProps,
} from "@/components/code-block-command";
import { GetStarted } from "@/components/get-started";
import { AGENT_AUDIT_PROMPT } from "@/lib/agent-prompt";

interface HomeFixture {
  getStarted: {
    bun: string;
    npm: string;
    pnpm: string;
    yarn: string;
  };
}

const readFixture = (): HomeFixture =>
  JSON.parse(
    readFileSync(
      new URL("fixtures/home-commands.v2.json", import.meta.url),
      "utf8"
    )
  ) as HomeFixture;

describe("home page Copybook surface", () => {
  it("renders get-started commands byte-identically to the v2 fixture", () => {
    // v2 is the canonical spelling per package manager (decision D2, slice 5).
    // Update it in the PR that intentionally changes this copy.
    const fixture = readFixture();
    const element = GetStarted();

    expect(isValidElement<CodeBlockCommandProps>(element)).toBe(true);
    if (!isValidElement<CodeBlockCommandProps>(element)) {
      return;
    }

    expect(element.type).toBe(CodeBlockCommand);
    expect({
      bun: element.props.bun,
      npm: element.props.npm,
      pnpm: element.props.pnpm,
      yarn: element.props.yarn,
    }).toEqual(fixture.getStarted);
    expect(element.props.prompt).toBe(AGENT_AUDIT_PROMPT);
  });
});
