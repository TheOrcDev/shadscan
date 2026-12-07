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
      new URL("fixtures/home-commands.v1.json", import.meta.url),
      "utf8"
    )
  ) as HomeFixture;

describe("home page Copybook surface", () => {
  it("renders get-started commands byte-identically to the v1 fixture", () => {
    // Delete this v1 fixture check in the first PR that intentionally changes
    // home page command spellings (slice 5).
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
