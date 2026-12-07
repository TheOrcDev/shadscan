import { readFileSync } from "node:fs";
import { collectCommands, render } from "@copybook/core";
import { describe, expect, it } from "vitest";
import { AGENT_AUDIT_PROMPT } from "../../lib/agent-prompt";
import { CLI_FLAGS, CLI_PACKAGE, EXECUTORS } from "../../lib/copybook/cli";
import {
  AGENT_PLACEHOLDERS,
  auditPrompt,
} from "../../lib/copybook/prompts/audit";

// The prompt's wording is reviewed through its Copybook snapshot,
// copybook/snapshots/shadscan.site.audit-prompt.md. These tests keep the
// product rules that must hold whatever the wording.

const LITERAL_URL_PATTERN = /https?:\/\//iu;
const DOMAIN_PATTERN = /\b(?:[a-z\d-]+\.)+(?:app|com|dev|io|net|org)\b/iu;
const BATCH_SIZE_PATTERN = /(?:10|ten) (?:unique )?pages/iu;
const DASHBOARD_ROUTE_PATTERN = /\/dashboard\b/iu;
const STOP_BEFORE_EDIT_PATTERN =
  /stop[\s\S]{0,160}approval[\s\S]{0,160}before (?:changing|editing)/iu;
const REGEX_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
const WHITESPACE = /\s+/u;
const PACKAGE_SPEC = "\0spec\0";

const escapeRegExp = (value: string) =>
  value.replaceAll(REGEX_SPECIAL_CHARACTERS, "\\$&");

// Each executor with the package spec as `@shadscan/cli` or
// `@shadscan/cli@<version>`, anchored at the start of a command.
const EXECUTOR_PATTERNS = Object.values(EXECUTORS).map((executor) => {
  const [before, after] = executor(PACKAGE_SPEC)
    .split(PACKAGE_SPEC)
    .map(escapeRegExp);
  return new RegExp(
    `^${before}${escapeRegExp(CLI_PACKAGE)}(?:@\\S+)?${after}(?=\\s|$)`,
    "u"
  );
});
const KNOWN_FLAGS = new Set<string>(Object.values(CLI_FLAGS));

describe("public agent audit prompt", () => {
  it("is byte-identical to the v1 prompt", () => {
    // Delete this assertion in the first PR that intentionally changes the
    // prompt's text; from then on the snapshot is the reviewed artifact.
    const v1 = readFileSync(
      new URL("fixtures/agent-audit-prompt.v1.txt", import.meta.url),
      "utf8"
    );
    expect(AGENT_AUDIT_PROMPT).toBe(v1);
  });

  it("keeps the agent placeholders as literal text", () => {
    for (const placeholder of Object.values(AGENT_PLACEHOLDERS)) {
      expect(AGENT_AUDIT_PROMPT).toContain(placeholder);
    }
    expect(auditPrompt.params).toEqual({});
  });

  it("never names a local or production target for the agent", () => {
    expect(AGENT_AUDIT_PROMPT).not.toContain("localhost");
    expect(AGENT_AUDIT_PROMPT).not.toMatch(LITERAL_URL_PATTERN);
    expect(AGENT_AUDIT_PROMPT).not.toMatch(DOMAIN_PATTERN);
    expect(AGENT_AUDIT_PROMPT).not.toMatch(DASHBOARD_ROUTE_PATTERN);
  });

  it("uses --check-ui, not the legacy --check-overflow alias", () => {
    expect(AGENT_AUDIT_PROMPT).not.toContain("--check-overflow");
  });

  it("stops for approval before editing", () => {
    expect(AGENT_AUDIT_PROMPT).toMatch(STOP_BEFORE_EDIT_PATTERN);
  });

  it("states the ten-page batch limit", () => {
    expect(AGENT_AUDIT_PROMPT).toMatch(BATCH_SIZE_PATTERN);
  });

  it("embeds only CLI command definitions with known executors and flags", () => {
    const commands = collectCommands(render(auditPrompt));
    expect(commands.map((command) => command.id)).toEqual([
      "shadscan.cli.prompt",
      "shadscan.cli.list-projects",
      "shadscan.cli.check-ui",
    ]);

    for (const { text } of commands) {
      const executor = EXECUTOR_PATTERNS.find((pattern) => pattern.test(text));
      expect(executor, text).toBeDefined();

      const flags = text
        .replace(executor ?? "", "")
        .split(WHITESPACE)
        .filter((token) => token.startsWith("--"));
      expect(flags.length, text).toBeGreaterThan(0);
      for (const flag of flags) {
        expect(KNOWN_FLAGS, `${flag} in ${text}`).toContain(flag);
      }
    }
  });
});
