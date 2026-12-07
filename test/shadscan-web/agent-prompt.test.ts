import { readFileSync } from "node:fs";
import { collectCommands, render, toSegments } from "@copybook/core";
import { describe, expect, it } from "vitest";
import { AGENT_AUDIT_PROMPT } from "../../lib/agent-prompt";
import { CLI_FLAGS, CLI_PACKAGE, EXECUTORS } from "../../lib/copybook/cli";
import {
  AGENT_PLACEHOLDERS,
  auditPrompt,
} from "../../lib/copybook/prompts/audit";
// CLI contract names the prompt tells agents to read. Taking them from the
// CLI means a rename there fails here, not silently in an agent's run.
import { AuditReportSchema } from "../../packages/cli/src/audit";
import {
  MAX_OVERFLOW_PAGES,
  OVERFLOW_CHECK_KIND,
  OverflowMeasurementSchema,
} from "../../packages/cli/src/overflow-check/contracts";
import type {
  WorkspaceDiscovery,
  WorkspaceProjectKind,
} from "../../packages/cli/src/workspace";

// The prompt's wording is reviewed through its Copybook snapshot,
// copybook/snapshots/shadscan.site.audit-prompt.md. These tests keep the
// product rules that must hold whatever the wording.

const LITERAL_URL_PATTERN = /https?:\/\//iu;
const DOMAIN_PATTERN = /\b(?:[a-z\d-]+\.)+(?:app|com|dev|io|net|org)\b/iu;
const DASHBOARD_ROUTE_PATTERN = /\/dashboard\b/iu;
const STOP_BEFORE_EDIT_PATTERN =
  /stop[\s\S]{0,160}approval[\s\S]{0,160}before (?:changing|editing)/iu;
const REGEX_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;
const WHITESPACE = /\s+/u;
const PACKAGE_SPEC = "\0spec\0";
const PROSE_FLAG_PATTERN = /(?<![\w-])--[a-z][a-z-]*/gu;
const NUMBER_WORDS: Readonly<Record<number, string>> = { 9: "nine", 10: "ten" };
// `--list-projects --json` prints a WorkspaceDiscovery; it has no runtime
// schema, so these are checked by the type checker instead.
const APPLICATION_KIND = "application" satisfies WorkspaceProjectKind;
const TRUNCATED_FIELD = "truncated" satisfies keyof WorkspaceDiscovery;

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
    expect(AGENT_AUDIT_PROMPT).toContain(CLI_FLAGS.checkUi);
    expect(AGENT_AUDIT_PROMPT).not.toContain("--check-overflow");
  });

  it("stops for approval before editing", () => {
    expect(AGENT_AUDIT_PROMPT).toMatch(STOP_BEFORE_EDIT_PATTERN);
  });

  it("states the CLI's page limit for each --check-ui batch", () => {
    const pages = NUMBER_WORDS[MAX_OVERFLOW_PAGES];
    const routes = NUMBER_WORDS[MAX_OVERFLOW_PAGES - 1];
    expect(pages, "add the new limit to NUMBER_WORDS").toBeDefined();
    expect(routes, "add the new limit to NUMBER_WORDS").toBeDefined();
    expect(AGENT_AUDIT_PROMPT).toContain(`maximum ${pages} unique pages`);
    expect(AGENT_AUDIT_PROMPT).toContain(
      `at most ${routes} same-origin ${CLI_FLAGS.route} paths`
    );
  });

  it("names the CLI report fields agents must read", () => {
    const verificationFields = Object.keys(
      AuditReportSchema.shape.agentHandoff.shape.verification.shape
    );
    expect(verificationFields).toContain("shadscanCommand");
    expect(AGENT_AUDIT_PROMPT).toContain("verification.shadscanCommand");

    expect(AGENT_AUDIT_PROMPT).toContain(`kind is "${APPLICATION_KIND}"`);
    expect(AGENT_AUDIT_PROMPT).toContain(`${TRUNCATED_FIELD} count`);
    expect(AGENT_AUDIT_PROMPT).toContain(`kind is "${OVERFLOW_CHECK_KIND}"`);

    const pageFields = Object.keys(OverflowMeasurementSchema.shape);
    for (const field of ["finalPath", "httpStatus"]) {
      expect(pageFields).toContain(field);
      expect(AGENT_AUDIT_PROMPT).toContain(field);
    }
  });

  it("keeps the command-safety rules", () => {
    expect(AGENT_AUDIT_PROMPT).toContain("Never stop a reused");
    expect(AGENT_AUDIT_PROMPT).toContain("separate process argument");
  });

  // Commands must come from t.cmd(); prose may only name known flags. This
  // catches a pasted raw command or a typo like --routes once the v1
  // fixture is gone.
  it("keeps raw commands and unknown flags out of the prose", () => {
    const prose = toSegments(render(auditPrompt))
      .filter((segment) => segment.in !== "command")
      .map((segment) => segment.text)
      .join("");
    expect(prose).not.toContain(CLI_PACKAGE);
    const flags = prose.match(PROSE_FLAG_PATTERN) ?? [];
    expect(flags.length).toBeGreaterThan(0);
    for (const flag of flags) {
      expect(KNOWN_FLAGS, flag).toContain(flag);
    }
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
