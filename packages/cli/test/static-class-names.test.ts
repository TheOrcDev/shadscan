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
      possible: [],
    });
    expect(classNamesOf("className={`sr-only`}").always).toEqual(["sr-only"]);
    expect(classNamesOf('class="outline-none"').always).toEqual([
      "outline-none",
    ]);
    expect(classNamesOf("")).toEqual({
      always: [],
      conditional: [],
      isDynamic: false,
      possible: [],
    });
  });

  it("reads unconditional arguments of class helpers as always-applied", () => {
    for (const helper of ["cn", "clsx", "cx", "twMerge", "utils.cn"]) {
      expect(classNamesOf(`className={${helper}("sr-only", "px-2")}`)).toEqual({
        always: ["sr-only", "px-2"],
        conditional: [],
        isDynamic: false,
        possible: [],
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
      possible: [],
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
      possible: [],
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
      possible: [],
    });
  });

  it("reads strings in unrecognized calls as possible classes only", () => {
    expect(
      classNamesOf(
        'className={cn(buttonVariants({ variant: "outline", className: "outline-none" }), className)}'
      )
    ).toEqual({
      always: [],
      conditional: [],
      isDynamic: true,
      possible: ["outline", "outline-none"],
    });
    expect(
      classNamesOf('className={button({ class: "sr-only" })}').always
    ).toEqual([]);
  });

  it("reads literal sides of string concatenation as always-applied", () => {
    expect(classNamesOf('className={"px-2 outline-none " + c}')).toEqual({
      always: ["px-2", "outline-none"],
      conditional: [],
      isDynamic: true,
      possible: [],
    });
    expect(
      classNamesOf('className={"sr-only px-" + size + " block"}').always
    ).toEqual(["sr-only", "block"]);
  });

  it("reads render-prop className return values as conditional", () => {
    expect(
      classNamesOf(
        'className={({ isActive }) => isActive ? "outline-none font-bold" : "outline-none"}'
      )
    ).toEqual({
      always: [],
      conditional: ["outline-none", "font-bold", "outline-none"],
      isDynamic: true,
      possible: [],
    });
    expect(
      classNamesOf(
        'className={function ({ isActive }) { if (isActive) { return "ring-2"; } return cn("px-2"); }}'
      ).conditional
    ).toEqual(["ring-2", "px-2"]);
  });

  it("reads cva compound variant classes as conditional", () => {
    expect(
      classNamesOf(
        'className={cva("inline-flex", { compoundVariants: [{ size: "sm", class: "outline-none" }, { size: "lg", className: ["h-12"] }] })}'
      ).conditional
    ).toEqual(["outline-none", "h-12"]);
  });
});
