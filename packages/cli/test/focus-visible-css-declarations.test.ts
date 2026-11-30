import { describe, expect, it } from "vitest";
import { focusVisibleNotSuppressedRule } from "../src/rules/focus-visible-not-suppressed";
import { createRuleFixture, runRule } from "./rule-fixture";

const expectCssStatus = async (
  css: string,
  status: "fail" | "pass"
): Promise<void> => {
  const fixture = await createRuleFixture();

  try {
    await fixture.write("src/globals.css", css);

    expect(
      (await runRule(fixture.rootDir, focusVisibleNotSuppressedRule)).status
    ).toBe(status);
  } finally {
    await fixture.cleanup();
  }
};

describe("focus-visible-not-suppressed CSS declarations", () => {
  it("detects outline removal as the last declaration without a semicolon", async () => {
    await expectCssStatus(".icon-btn { color: red; outline: none }", "fail");
    await expectCssStatus(".icon-btn{outline:0}", "fail");
  });

  it("detects outline removal marked !important", async () => {
    await expectCssStatus(".icon-btn { outline: none !important; }", "fail");
    await expectCssStatus(".icon-btn { outline: 0!important }", "fail");
  });

  it("accepts a matching !important focus replacement", async () => {
    await expectCssStatus(
      `
        .icon-btn { outline: none !important }
        .icon-btn:focus-visible { box-shadow: 0 0 0 2px currentColor !important }
      `,
      "pass"
    );
  });

  it("does not treat an !important none value as a visible replacement", async () => {
    await expectCssStatus(
      ".icon-btn:focus { box-shadow: none !important; outline: none }",
      "fail"
    );
  });

  it("uses the declaration that wins inside one rule", async () => {
    await expectCssStatus(
      ".btn:focus { outline: 2px solid currentColor; outline: none }",
      "fail"
    );
    await expectCssStatus(
      ".btn:focus { outline: none; outline: 2px solid currentColor }",
      "pass"
    );
    await expectCssStatus(
      ".btn:focus { outline: 2px solid currentColor !important; outline: none }",
      "pass"
    );
    await expectCssStatus(
      ".btn:focus { outline: 2px solid currentColor; outline: none !important }",
      "fail"
    );
  });

  it("ignores outline removal inside a CSS comment", async () => {
    await expectCssStatus(".btn { color: red; /* outline: none; */ }", "pass");
  });
});
