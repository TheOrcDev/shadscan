import {
  createSourceFile,
  isFunctionDeclaration,
  type Node,
  ScriptKind,
  ScriptTarget,
} from "typescript";
import { describe, expect, it } from "vitest";
import {
  getNamedFunctionDeclarations,
  getNamedVariableDeclarations,
  getRangeWalkRoot,
  walkNodes,
} from "../src/ast";
import { createNamePatternCache } from "../src/rules/name-pattern-cache";

const SAMPLE_SOURCE = `
import { useState } from "react";

// Leading comment before the first declaration.
export function SaveButton({ pending: isSaving }: { pending: boolean }) {
  const label = isSaving ? "Saving" : "Save";
  if (!isSaving) {
    return <button disabled={isSaving}>{label}</button>;
  }
  return <Spinner aria-busy />;
}

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLInputElement;

export const Toolbar = () => {
  const [open, setOpen] = useState(false);
  const items = ["a", "b"];
  const handler = function onKey(event: KeyboardEvent) {
    if (isTypingTarget(event.target)) {
      return;
    }
    setOpen(!open);
  };

  return (
    <div onKeyDown={handler}>
      {items.map((item) => (
        <SaveButton key={item} pending={open} />
      ))}
    </div>
  );
};

function isTypingTarget2() {
  return false;
}
`;

const parse = () =>
  createSourceFile(
    "fixture.tsx",
    SAMPLE_SOURCE,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );

const collectInRange = (root: Node, start: number, end: number): Node[] => {
  const sourceFile = root.getSourceFile();
  const nodes: Node[] = [];

  walkNodes(root, (node) => {
    if (node.getStart(sourceFile) >= start && node.getEnd() <= end) {
      nodes.push(node);
    }
  });

  return nodes.filter((node) => node.getStart(sourceFile) < node.getEnd());
};

describe("getRangeWalkRoot", () => {
  it("finds every in-range node a whole-file walk would find", () => {
    const sourceFile = parse();
    const ranges: [number, number][] = [
      [0, sourceFile.getEnd()],
      [0, 0],
      [17, 160],
    ];

    walkNodes(sourceFile, (node) => {
      ranges.push([node.getStart(sourceFile), node.getEnd()]);
      ranges.push([node.pos, node.end]);
    });

    for (let offset = 0; offset < sourceFile.getEnd(); offset += 37) {
      ranges.push([offset, Math.min(sourceFile.getEnd(), offset + 90)]);
    }

    for (const [start, end] of ranges) {
      const root = getRangeWalkRoot(sourceFile, start, end);

      expect(collectInRange(root, start, end)).toEqual(
        collectInRange(sourceFile, start, end)
      );
    }
  });

  it("starts the walk at the scope instead of the file root", () => {
    const sourceFile = parse();
    const declaration = sourceFile.statements.find(isFunctionDeclaration);

    if (!declaration) {
      throw new Error("Expected a function declaration in the fixture.");
    }

    expect(
      getRangeWalkRoot(
        sourceFile,
        declaration.getStart(sourceFile),
        declaration.getEnd()
      )
    ).toBe(declaration);
  });
});

describe("declaration index", () => {
  it("lists named function declarations in source order", () => {
    const sourceFile = parse();
    const [declaration] = getNamedFunctionDeclarations(
      sourceFile,
      "isTypingTarget"
    );

    expect(declaration?.node.getText(sourceFile)).toBe(
      "(target: EventTarget | null) =>\n  target instanceof HTMLInputElement"
    );
    expect(declaration?.bindingStart).toBe(
      SAMPLE_SOURCE.indexOf("isTypingTarget = ")
    );
    expect(
      getNamedFunctionDeclarations(sourceFile, "isTypingTarget2").map(
        (entry) => entry.bindingStart
      )
    ).toEqual([null]);
    expect(
      getNamedFunctionDeclarations(sourceFile, "handler").map((entry) =>
        entry.node.getText(sourceFile).slice(0, 14)
      )
    ).toEqual(["function onKey"]);
    expect(getNamedFunctionDeclarations(sourceFile, "label")).toEqual([]);
    expect(getNamedFunctionDeclarations(sourceFile, "missing")).toEqual([]);
  });

  it("lists identifier variable declarations with initializers", () => {
    const sourceFile = parse();

    expect(
      getNamedVariableDeclarations(sourceFile, "items").map((declaration) =>
        declaration.getText(sourceFile)
      )
    ).toEqual(['items = ["a", "b"]']);
    expect(getNamedVariableDeclarations(sourceFile, "open")).toEqual([]);
    expect(getNamedVariableDeclarations(sourceFile, "Toolbar")).toHaveLength(1);
  });

  it("reuses one index per AST", () => {
    const sourceFile = parse();

    expect(getNamedFunctionDeclarations(sourceFile, "Toolbar")).toBe(
      getNamedFunctionDeclarations(sourceFile, "Toolbar")
    );
  });
});

describe("createNamePatternCache", () => {
  it("reuses compiled patterns and stays bounded", () => {
    let compiled = 0;
    const getPattern = createNamePatternCache((name) => {
      compiled += 1;
      return new RegExp(`\\b${name}\\b`);
    }, 2);

    const first = getPattern("isPending");
    expect(getPattern("isPending")).toBe(first);
    expect(first.test("disabled={isPending}")).toBe(true);
    expect(compiled).toBe(1);

    getPattern("loading");
    getPattern("pending");
    expect(compiled).toBe(3);
    expect(getPattern("isPending")).not.toBe(first);
    expect(compiled).toBe(4);
  });
});
