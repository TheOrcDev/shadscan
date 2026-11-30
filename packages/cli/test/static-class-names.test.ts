import {
  createSourceFile,
  forEachChild,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  type JsxOpeningLikeElement,
  type Node,
  ScriptKind,
  ScriptTarget,
} from "typescript";
import { describe, expect, it } from "vitest";
import { getStaticClassNames } from "../src/ast";

const getFirstElement = (source: string): JsxOpeningLikeElement => {
  const sourceFile = createSourceFile(
    "fixture.tsx",
    source,
    ScriptTarget.Latest,
    true,
    ScriptKind.TSX
  );
  let element: JsxOpeningLikeElement | null = null;

  const visit = (node: Node): void => {
    if (element) {
      return;
    }

    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      element = node;
      return;
    }

    forEachChild(node, visit);
  };

  visit(sourceFile);

  if (!element) {
    throw new Error("Fixture has no JSX element.");
  }

  return element;
};

const classNamesOf = (attribute: string) =>
  getStaticClassNames(getFirstElement(`const view = <span ${attribute} />;`));

describe("getStaticClassNames", () => {
  it("reads static string and expression literals as always-applied", () => {
    expect(classNamesOf('className="sr-only  px-2"')).toEqual({
      always: ["sr-only", "px-2"],
      conditional: [],
      isDynamic: false,
    });
    expect(classNamesOf("className={`sr-only`}").always).toEqual(["sr-only"]);
    expect(classNamesOf('class="outline-none"').always).toEqual([
      "outline-none",
    ]);
    expect(classNamesOf("")).toEqual({
      always: [],
      conditional: [],
      isDynamic: false,
    });
  });

  it("reads unconditional arguments of class helpers as always-applied", () => {
    for (const helper of ["cn", "clsx", "cx", "twMerge", "utils.cn"]) {
      expect(classNamesOf(`className={${helper}("sr-only", "px-2")}`)).toEqual({
        always: ["sr-only", "px-2"],
        conditional: [],
        isDynamic: false,
      });
    }
  });

  it("reports branch, logical, and object-key classes as conditional", () => {
    expect(
      classNamesOf(
        'className={cn("px-2", isOpen ? "sr-only" : "block", isHidden && "hidden", label ?? "fallback", { "font-bold": isActive, "underline": true, "italic": false })}'
      )
    ).toEqual({
      always: ["px-2", "underline"],
      conditional: ["sr-only", "block", "hidden", "fallback", "font-bold"],
      isDynamic: true,
    });
  });

  it("keeps whole template tokens and drops tokens glued to substitutions", () => {
    expect(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: TSX fixture source containing a template literal.
      classNamesOf("className={`sr-only text-${size} px-2 ${extra}`}")
    ).toEqual({
      always: ["sr-only", "px-2"],
      conditional: [],
      isDynamic: true,
    });
  });

  it("reads cva base classes as always and variants as conditional", () => {
    expect(
      classNamesOf(
        'className={cva("inline-flex", { variants: { size: { sm: "h-8", lg: ["h-10", "px-6"] } } })}'
      )
    ).toEqual({
      always: ["inline-flex"],
      conditional: ["h-8", "h-10", "px-6"],
      isDynamic: false,
    });
  });

  it("marks unknown calls and identifiers as dynamic without collecting their strings", () => {
    expect(
      classNamesOf(
        'className={cn(buttonVariants({ variant: "outline" }), className)}'
      )
    ).toEqual({
      always: [],
      conditional: [],
      isDynamic: true,
    });
  });
});
