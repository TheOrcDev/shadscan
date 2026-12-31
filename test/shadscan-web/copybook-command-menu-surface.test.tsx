import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CommandMenu } from "@/components/command-menu";
import { SiteHeader } from "@/components/site-header";
import { AGENT_AUDIT_PROMPT } from "@/lib/agent-prompt";

vi.mock("@/app/globals.css", () => ({}));
vi.mock("@vercel/analytics/next", () => ({
  Analytics: () => null,
}));
vi.mock("next/font/google", () => ({
  Geist_Mono: () => ({ variable: "--font-mono" }),
  Nunito_Sans: () => ({ variable: "--font-heading" }),
  Outfit: () => ({ variable: "--font-sans" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/public-github-repository", () => ({
  getHeaderGitHubRepository: () =>
    Promise.resolve({ name: "TheOrcDev/shadscan", stargazersCount: 0 }),
}));

interface CommandMenuFixture {
  sourceCommand: string;
}

const readFixture = (): CommandMenuFixture =>
  JSON.parse(
    readFileSync(
      new URL("fixtures/command-menu-commands.v2.json", import.meta.url),
      "utf8"
    )
  ) as CommandMenuFixture;

const findElement = <P,>(
  node: ReactNode,
  component: unknown
): ReactElement<P> | undefined => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement<P>(child, component);
      if (found) {
        return found;
      }
    }
    return undefined;
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return undefined;
  }

  if (node.type === component) {
    return node as ReactElement<P>;
  }

  return node.props.children === undefined
    ? undefined
    : findElement<P>(node.props.children, component);
};

describe("command menu Copybook surface", () => {
  it("renders the source command on the server byte-identically to the v2 fixture", async () => {
    // v2 is the canonical spelling per package manager (decision D2, slice 5).
    // Update it in the PR that intentionally changes this copy.
    const fixture = readFixture();
    const { default: RootLayout } = await import("@/app/layout");
    const layoutTree = await RootLayout({ children: null });

    const header = findElement<{
      agentAuditPrompt: string;
      githubRepository: { name: string; stargazersCount: number };
      sourceCommand: string;
    }>(layoutTree, SiteHeader);
    expect(header).toBeDefined();
    if (!header) {
      return;
    }

    expect(header.props.sourceCommand).toBe(fixture.sourceCommand);
    expect(header.props.agentAuditPrompt).toBe(AGENT_AUDIT_PROMPT);

    const headerTree = SiteHeader(header.props);
    const commandMenu = findElement<{
      agentAuditPrompt: string;
      repositoryUrl?: string;
      sourceCommand: string;
    }>(headerTree, CommandMenu);
    expect(commandMenu).toBeDefined();
    if (!commandMenu) {
      return;
    }

    expect(commandMenu.props.sourceCommand).toBe(fixture.sourceCommand);
    expect(commandMenu.props.agentAuditPrompt).toBe(AGENT_AUDIT_PROMPT);
  });
});
