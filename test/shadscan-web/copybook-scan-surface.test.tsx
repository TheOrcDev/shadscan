import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ScanPage from "@/app/scan/page";
import { CliFallback, RepositoryScanner } from "@/app/scan/repository-scanner";

interface ScanFixture {
  localScanCommand: string;
}

const readFixture = (): ScanFixture =>
  JSON.parse(
    readFileSync(
      new URL("fixtures/scan-commands.v2.json", import.meta.url),
      "utf8"
    )
  ) as ScanFixture;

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

describe("scan page Copybook surface", () => {
  it("renders the local scan fallback command byte-identically to the v2 fixture", () => {
    // v2 is the canonical spelling per package manager (decision D2, slice 5).
    // Update it in the PR that intentionally changes this copy.
    const fixture = readFixture();
    const scanner = findElement<{ localScanCommand: string }>(
      ScanPage(),
      RepositoryScanner
    );

    expect(scanner).toBeDefined();
    if (!scanner) {
      return;
    }

    expect(scanner.props.localScanCommand).toBe(fixture.localScanCommand);

    const rootMarkup = renderToStaticMarkup(
      <CliFallback localScanCommand={scanner.props.localScanCommand} />
    );
    expect(rootMarkup).toContain(`>${fixture.localScanCommand}</code>`);

    const dotMarkup = renderToStaticMarkup(
      <CliFallback
        localScanCommand={scanner.props.localScanCommand}
        projectPath="."
      />
    );
    expect(dotMarkup).toContain(`>${fixture.localScanCommand}</code>`);

    const nestedMarkup = renderToStaticMarkup(
      <CliFallback
        localScanCommand={scanner.props.localScanCommand}
        projectPath="apps/web"
      />
    );
    expect(nestedMarkup).toContain(
      `>${fixture.localScanCommand} apps/web</code>`
    );
  });
});
