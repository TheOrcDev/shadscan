import { describe, expect, it } from "vitest";
import type { AuditFinding } from "../src/audit";
import { globalHotkeysAreSafeRule } from "../src/rules/global-hotkeys-are-safe";
import { createRuleFixture, runRule } from "./rule-fixture";

const runHotkeysFixture = async (source: string): Promise<AuditFinding> => {
  const fixture = await createRuleFixture();

  try {
    await fixture.write("src/hotkeys.tsx", source);
    return await runRule(fixture.rootDir, globalHotkeysAreSafeRule);
  } finally {
    await fixture.cleanup();
  }
};

describe("global-hotkeys-are-safe handler and cleanup scope", () => {
  it("inspects a hoisted handler declared later in the module", async () => {
    const finding = await runHotkeysFixture(`
      export function Shortcuts() {
        useEffect(() => {
          document.addEventListener("keydown", onKeyDown);
          return () => document.removeEventListener("keydown", onKeyDown);
        }, []);
        return null;
      }

      function onKeyDown(event: KeyboardEvent) {
        if ((event.metaKey || event.ctrlKey) && event.key === "k") openPalette();
      }
    `);

    expect(finding.status).toBe("pass");
  });

  it("still inspects a hoisted handler that is unsafe", async () => {
    const finding = await runHotkeysFixture(`
      export function Shortcuts() {
        useEffect(() => {
          document.addEventListener("keydown", onKeyDown);
          return () => document.removeEventListener("keydown", onKeyDown);
        }, []);
        return null;
      }

      function onKeyDown(event: KeyboardEvent) {
        if (event.key === "d") toggleTheme();
      }
    `);

    expect(finding.status).toBe("fail");
    expect(finding.evidence[0]?.message).toBe(
      "Bare-key global shortcut can fire while the user is typing."
    );
  });

  it("inspects a component-level handler declared after the effect", async () => {
    const finding = await runHotkeysFixture(`
      export function Shortcuts() {
        useEffect(() => {
          window.addEventListener("keydown", onKeyDown);
          return () => window.removeEventListener("keydown", onKeyDown);
        }, []);

        const onKeyDown = (event: KeyboardEvent) => {
          if (event.metaKey && event.key === "k") openPalette();
        };

        return null;
      }
    `);

    expect(finding.status).toBe("pass");
  });

  it("resolves the handler binding in scope, not an unrelated same-named one", async () => {
    const finding = await runHotkeysFixture(`
      function legacyBindings() {
        const onKeyDown = (event: KeyboardEvent) => {
          if (event.key === "d") toggleTheme();
        };
        return onKeyDown;
      }

      export function Shortcuts() {
        useEffect(() => {
          window.addEventListener("keydown", onKeyDown);
          return () => window.removeEventListener("keydown", onKeyDown);
        }, []);
        return null;
      }

      function onKeyDown(event: KeyboardEvent) {
        if (event.metaKey && event.key === "k") openPalette();
      }
    `);

    expect(finding.status).toBe("pass");
  });

  it("does not inspect an outer declaration shadowed by a parameter", async () => {
    const finding = await runHotkeysFixture(`
      function onKeyDown(event: KeyboardEvent) {
        if (event.metaKey && event.key === "k") openPalette();
      }

      export function useGlobalKeydown(onKeyDown: (event: KeyboardEvent) => void) {
        useEffect(() => {
          window.addEventListener("keydown", onKeyDown);
          return () => window.removeEventListener("keydown", onKeyDown);
        }, [onKeyDown]);
      }
    `);

    expect(finding.status).toBe("fail");
    expect(finding.evidence[0]?.message).toBe(
      "Global keydown listener uses a handler that could not be inspected."
    );
  });

  it("requires cleanup in the effect that registered the listener", async () => {
    const finding = await runHotkeysFixture(`
      export function Shortcuts() {
        useEffect(() => {
          const onKeyDown = (event: KeyboardEvent) => {
            if (event.metaKey && event.key === "k") openPalette();
          };
          window.addEventListener("keydown", onKeyDown);
        }, []);

        useEffect(() => {
          const onKeyDown = () => undefined;
          return () => window.removeEventListener("keydown", onKeyDown);
        }, []);

        return null;
      }
    `);

    expect(finding.status).toBe("fail");
    expect(finding.evidence[0]?.message).toBe(
      "Global keydown listener has no matching cleanup."
    );
  });

  it("accepts cleanup returned from the registering effect", async () => {
    const finding = await runHotkeysFixture(`
      export function Shortcuts() {
        useEffect(() => {
          const onKeyDown = (event: KeyboardEvent) => {
            if (event.metaKey && event.key === "k") openPalette();
          };
          window.addEventListener("keydown", onKeyDown);
          return () => window.removeEventListener("keydown", onKeyDown);
        }, []);

        return null;
      }
    `);

    expect(finding.status).toBe("pass");
  });
});
