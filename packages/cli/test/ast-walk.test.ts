import {
  createSourceFile,
  forEachChild,
  isIdentifier,
  isJsxElement,
  type Node,
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
} from "typescript";
import { describe, expect, it } from "vitest";
import { WALK_SKIP_CHILDREN, WALK_STOP, walkNodes } from "../src/ast";

const DEEP_EXPRESSION_TERMS = 50_000;

const parse = (content: string) =>
  createSourceFile(
    "fixture.tsx",
    content,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );

const SAMPLE_SOURCE = `
import { Button } from "@/components/ui/button";

export function Toolbar({ items }: { items: string[] }) {
  const label = items.length > 0 ? "Items" : "Empty";

  return (
    <nav aria-label={label}>
      {items.map((item) => (
        <Button key={item} onClick={() => console.info(item)}>
          {item}
        </Button>
      ))}
    </nav>
  );
}
`;

// The previous recursive implementation, kept as the visit-order oracle.
const walkRecursively = (
  node: Node,
  visitor: (node: Node, ancestors: Node[]) => void,
  ancestors: Node[] = []
): void => {
  visitor(node, ancestors);
  forEachChild(node, (child) => {
    walkRecursively(child, visitor, [...ancestors, node]);
  });
};

describe("walkNodes", () => {
  it("visits nodes in the same pre-order with the same ancestors", () => {
    const sourceFile = parse(SAMPLE_SOURCE);
    const expected: [Node, Node[]][] = [];
    const actual: [Node, Node[]][] = [];

    walkRecursively(sourceFile, (node, ancestors) => {
      expected.push([node, ancestors]);
    });
    walkNodes(sourceFile, (node, ancestors) => {
      actual.push([node, [...ancestors]]);
    });

    expect(actual.length).toBeGreaterThan(50);
    expect(actual.length).toBe(expected.length);
    for (const [index, [node, ancestors]] of actual.entries()) {
      const [expectedNode, expectedAncestors] = expected[index] ?? [];
      expect(node).toBe(expectedNode);
      expect(ancestors).toEqual(expectedAncestors);
    }
  });

  it("walks very deep expressions without overflowing the call stack", () => {
    const terms = Array.from(
      { length: DEEP_EXPRESSION_TERMS },
      (_, index) => `a${index}`
    );
    const sourceFile = parse(`export const total = ${terms.join(" + ")};\n`);
    let identifierCount = 0;
    let maxDepth = 0;

    expect(() =>
      walkNodes(sourceFile, (node, ancestors) => {
        maxDepth = Math.max(maxDepth, ancestors.length);
        if (isIdentifier(node) && node.text.startsWith("a")) {
          identifierCount += 1;
        }
      })
    ).not.toThrow();
    expect(identifierCount).toBe(DEEP_EXPRESSION_TERMS);
    expect(maxDepth).toBeGreaterThan(DEEP_EXPRESSION_TERMS);
  });

  it("skips a node's descendants when the visitor asks to", () => {
    const sourceFile = parse(SAMPLE_SOURCE);
    const visitedKinds = new Set<SyntaxKind>();
    let jsxElementCount = 0;

    walkNodes(sourceFile, (node) => {
      visitedKinds.add(node.kind);
      if (isJsxElement(node)) {
        jsxElementCount += 1;
        return WALK_SKIP_CHILDREN;
      }
    });

    expect(jsxElementCount).toBe(1);
    expect(visitedKinds.has(SyntaxKind.JsxOpeningElement)).toBe(false);
    expect(visitedKinds.has(SyntaxKind.ReturnStatement)).toBe(true);
  });

  it("stops the whole walk when the visitor asks to", () => {
    const sourceFile = parse(SAMPLE_SOURCE);
    const visited: Node[] = [];

    walkNodes(sourceFile, (node) => {
      visited.push(node);
      return isJsxElement(node) ? WALK_STOP : undefined;
    });

    const last = visited.at(-1);
    expect(last && isJsxElement(last)).toBe(true);
    expect(visited.filter((node) => isJsxElement(node))).toHaveLength(1);
  });
});
