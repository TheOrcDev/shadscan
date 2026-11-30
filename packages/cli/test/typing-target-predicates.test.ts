import { describe, expect, it } from "vitest";
import type { AuditFinding, AuditRule } from "../src/audit";
import { globalHotkeysAreSafeRule } from "../src/rules/global-hotkeys-are-safe";
import { highConfidenceRules } from "../src/rules/high-confidence";
import { createRuleFixture, runRule } from "./rule-fixture";

const COMPLETE_PREDICATE_BODY = `
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
`;

const hotkeyComponent = (imports: string, guard: string): string => `
  import { useEffect } from "react";
  ${imports}

  export function Shortcuts() {
    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        ${guard}
        if (event.key === "d") toggleTheme();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }, []);
    return null;
  }
`;

const runFixture = async (
  files: Record<string, string>,
  rule: AuditRule = globalHotkeysAreSafeRule
): Promise<AuditFinding> => {
  const fixture = await createRuleFixture({
    "next-themes": "0.4.6",
    react: "19.2.4",
  });

  try {
    for (const [filePath, content] of Object.entries(files)) {
      await fixture.write(filePath, content);
    }

    return await runRule(fixture.rootDir, rule);
  } finally {
    await fixture.cleanup();
  }
};

const themeHotkeyPresentRule = highConfidenceRules.find(
  (rule) => rule.id === "theme-hotkey-present"
);

describe("typing-target guard predicates", () => {
  it("resolves a predicate imported through the @/ alias", async () => {
    const finding = await runFixture({
      "lib/dom.ts": `export function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
      "src/hotkeys.tsx": hotkeyComponent(
        'import { isTypingTarget } from "@/lib/dom";',
        "if (isTypingTarget(event.target)) return;"
      ),
    });

    expect(finding.status).toBe("pass");
  });

  it("resolves a predicate imported through tsconfig paths", async () => {
    const finding = await runFixture({
      "src/hotkeys.tsx": hotkeyComponent(
        'import { isTypingTarget } from "@/lib/dom";',
        "if (isTypingTarget(event.target)) return;"
      ),
      "src/lib/dom.ts": `export const isTypingTarget = (target: EventTarget | null) => {${COMPLETE_PREDICATE_BODY}};`,
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } },
      }),
    });

    expect(finding.status).toBe("pass");
  });

  it("resolves aliased, default, and re-exported predicates", async () => {
    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            'import { isTypingTarget as isEditable } from "./dom";',
            "if (isEditable(event.target)) return;"
          ),
          "src/dom.ts": `function check(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}\nexport { check as isTypingTarget };`,
        })
      ).status
    ).toBe("pass");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            'import isTypingTarget from "./dom";',
            "if (isTypingTarget(event.target)) return;"
          ),
          "src/dom.ts": `export default function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
        })
      ).status
    ).toBe("pass");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            'import isTypingTarget from "./dom";',
            "if (isTypingTarget(event.target)) return;"
          ),
          "src/dom.ts": `const check = (target: EventTarget | null) => {${COMPLETE_PREDICATE_BODY}};\nexport default check;`,
        })
      ).status
    ).toBe("pass");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            'import { isTypingTarget } from "./lib";',
            "if (isTypingTarget(event.target)) return;"
          ),
          "src/lib/dom.ts": `export function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
          "src/lib/index.ts": 'export * from "./dom";',
        })
      ).status
    ).toBe("pass");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            'import { isTypingTarget } from "./lib";',
            "if (isTypingTarget(event.target)) return;"
          ),
          "src/lib/dom.ts": `export function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
          "src/lib/index.ts": 'export { isTypingTarget } from "./dom";',
        })
      ).status
    ).toBe("pass");
  });

  it("inspects a predicate that takes the event instead of its target", async () => {
    const finding = await runFixture({
      "src/hotkeys.tsx": hotkeyComponent(
        `function isEditable(event: KeyboardEvent) {
          const target = event.target;
          ${COMPLETE_PREDICATE_BODY}
        }`,
        "if (isEditable(event)) return;"
      ),
    });

    expect(finding.status).toBe("pass");
  });

  it("still rejects an incomplete imported predicate", async () => {
    const finding = await runFixture({
      "src/dom.ts": `export function isTypingTarget(target: EventTarget | null) {
        return target instanceof HTMLElement && target.tagName === "INPUT";
      }`,
      "src/hotkeys.tsx": hotkeyComponent(
        'import { isTypingTarget } from "./dom";',
        "if (isTypingTarget(event.target)) return;"
      ),
    });

    expect(finding.status).toBe("fail");
  });

  it("does not trust a predicate imported from outside the project", async () => {
    const finding = await runFixture({
      "src/hotkeys.tsx": hotkeyComponent(
        'import { isTypingTarget } from "some-hotkey-package";',
        "if (isTypingTarget(event.target)) return;"
      ),
    });

    expect(finding.status).toBe("fail");
  });

  it("stops at circular re-exports", async () => {
    const finding = await runFixture({
      "src/a.ts": 'export * from "./b";',
      "src/b.ts": 'export * from "./a";',
      "src/hotkeys.tsx": hotkeyComponent(
        'import { isTypingTarget } from "./a";',
        "if (isTypingTarget(event.target)) return;"
      ),
    });

    expect(finding.status).toBe("fail");
  });

  it("walks a wide cyclic barrel mesh once per module", async () => {
    const barrelCount = 16;
    const barrels = Object.fromEntries(
      Array.from({ length: barrelCount }, (_, index) => [
        `src/barrels/b${index}.ts`,
        Array.from({ length: barrelCount }, (_unused, other) => other)
          .filter((other) => other !== index)
          .map((other) => `export * from "./b${other}";`)
          .join("\n"),
      ])
    );
    const importer = hotkeyComponent(
      'import { isTypingTarget } from "./barrels/b0";',
      "if (isTypingTarget(event.target)) return;"
    );

    const unresolvedStart = performance.now();
    const unresolved = await runFixture({
      ...barrels,
      "src/barrels/b15.ts": `${barrels["src/barrels/b15.ts"]}\nexport const isTypingTarget = memoize((target: EventTarget | null) => target);`,
      "src/hotkeys.tsx": importer,
    });
    const unresolvedDuration = performance.now() - unresolvedStart;

    expect(unresolved.status).toBe("fail");
    expect(unresolvedDuration).toBeLessThan(1000);

    const resolved = await runFixture({
      ...barrels,
      "src/barrels/b15.ts": `${barrels["src/barrels/b15.ts"]}\nexport function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
      "src/hotkeys.tsx": importer,
    });

    expect(resolved.status).toBe("pass");
  });

  it("requires a predicate to inspect the focused element", async () => {
    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            `const pageHasFormFields = () =>
              document.querySelectorAll("input, textarea, select, [contenteditable]").length > 0;`,
            "if (pageHasFormFields()) return;"
          ),
        })
      ).status
    ).toBe("fail");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            `const hasFormFields = (root: Document) =>
              root.querySelectorAll("input, textarea, select, [contenteditable]").length > 0;`,
            "if (hasFormFields(document)) return;"
          ),
        })
      ).status
    ).toBe("fail");

    expect(
      (
        await runFixture({
          "src/hotkeys.tsx": hotkeyComponent(
            `function isTypingInFocusedField() {
              const target = document.activeElement;
              ${COMPLETE_PREDICATE_BODY}
            }`,
            "if (isTypingInFocusedField()) return;"
          ),
        })
      ).status
    ).toBe("pass");
  });

  it("does not follow a type-only import", async () => {
    const finding = await runFixture({
      "src/dom.ts": `export function isTypingTarget(target: EventTarget | null) {${COMPLETE_PREDICATE_BODY}}`,
      "src/hotkeys.tsx": hotkeyComponent(
        'import type { isTypingTarget } from "./dom";',
        "if (isTypingTarget(event.target)) return;"
      ),
    });

    expect(finding.status).toBe("fail");
  });

  it("lets theme-hotkey-present accept an imported predicate taking the event", async () => {
    if (!themeHotkeyPresentRule) {
      throw new Error("theme-hotkey-present rule is not registered.");
    }

    const finding = await runFixture(
      {
        "components/theme-hotkey.tsx": `
          "use client";
          import { useEffect } from "react";
          import { useTheme } from "next-themes";
          import { isEditable } from "@/lib/dom";

          export function ThemeHotkey() {
            const { resolvedTheme, setTheme } = useTheme();
            useEffect(() => {
              function onKeyDown(event: KeyboardEvent) {
                if (event.key.toLowerCase() !== "d") return;
                if (isEditable(event)) return;
                setTheme(resolvedTheme === "dark" ? "light" : "dark");
              }
              window.addEventListener("keydown", onKeyDown);
              return () => window.removeEventListener("keydown", onKeyDown);
            }, [resolvedTheme, setTheme]);
            return null;
          }
        `,
        "lib/dom.ts": `export function isEditable(event: KeyboardEvent) {
          const target = event.target;
          ${COMPLETE_PREDICATE_BODY}
        }`,
      },
      themeHotkeyPresentRule
    );

    expect(finding.status).toBe("pass");
  });
});
