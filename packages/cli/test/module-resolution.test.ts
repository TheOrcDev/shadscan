import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseProjectSourceFiles } from "../src/ast";
import { discoverProject } from "../src/discovery";
import {
  getProjectModuleResolver,
  resolveProjectModulePath,
} from "../src/rules/module-resolution";
import { createRuleFixture } from "./rule-fixture";

describe("rule module resolution", () => {
  it("resolves Vite-only aliases the same way the render graph does", async () => {
    const fixture = await createRuleFixture({ react: "19.2.4", vite: "7.0.0" });

    try {
      await fixture.write(
        "vite.config.ts",
        'import path from "node:path"; import { defineConfig } from "vite"; export default defineConfig({ resolve: { alias: { "@components": path.resolve(__dirname, "./src/components"), "~": path.resolve(__dirname, "./src"), "@shared": path.resolve(__dirname, "./src/vite-shared") } } });'
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { paths: { "@shared/*": ["./src/ts-shared/*"] } },
        })
      );
      await fixture.write("src/main.tsx", "export const main = 1;\n");
      await fixture.write("src/components/button.tsx", "export const B = 1;\n");
      await fixture.write("src/lib/util/index.ts", "export const u = 1;\n");
      await fixture.write("src/ts-shared/value.ts", "export const t = 1;\n");
      await fixture.write("src/vite-shared/value.ts", "export const v = 1;\n");

      const project = await discoverProject(fixture.rootDir);
      const parsedFiles = await parseProjectSourceFiles(project);
      const indexed = new Set(
        parsedFiles.map((file) => path.resolve(file.filePath))
      );
      const resolver = await getProjectModuleResolver(project, fixture.rootDir);
      const resolve = (moduleName: string) =>
        resolveProjectModulePath({
          containingFile: path.join(fixture.rootDir, "src/main.tsx"),
          hasCandidate: (candidate) => indexed.has(candidate),
          moduleName,
          project,
          resolver,
        });

      expect(await getProjectModuleResolver(project, fixture.rootDir)).toBe(
        resolver
      );
      expect(resolve("@components/button")).toBe(
        path.join(fixture.rootDir, "src/components/button.tsx")
      );
      expect(resolve("~/lib/util")).toBe(
        path.join(fixture.rootDir, "src/lib/util/index.ts")
      );
      // tsconfig `paths` take precedence over a Vite alias for the same key.
      expect(resolve("@shared/value")).toBe(
        path.join(fixture.rootDir, "src/ts-shared/value.ts")
      );
      expect(resolve("~/missing")).toBeNull();
    } finally {
      await fixture.cleanup();
    }
  });
});
