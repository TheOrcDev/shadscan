import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSourceFile,
  isExportDeclaration,
  isImportDeclaration,
  isStringLiteral,
  ScriptTarget,
  type Statement,
} from "typescript";
import { describe, expect, it } from "vitest";

const sourceDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src"
);

/**
 * Mirrors what the bundler keeps: `import type`, imports whose every named
 * binding is a type, and dynamic `import()` calls never load at startup.
 */
const getRuntimeSpecifier = (statement: Statement): string | null => {
  if (isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.isTypeOnly) {
      return null;
    }

    const bindings = clause?.namedBindings;
    const onlyTypeSpecifiers =
      clause !== undefined &&
      clause.name === undefined &&
      bindings !== undefined &&
      "elements" in bindings &&
      bindings.elements.length > 0 &&
      bindings.elements.every((element) => element.isTypeOnly);

    return !onlyTypeSpecifiers && isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : null;
  }

  if (
    isExportDeclaration(statement) &&
    !statement.isTypeOnly &&
    statement.moduleSpecifier &&
    isStringLiteral(statement.moduleSpecifier)
  ) {
    return statement.moduleSpecifier.text;
  }

  return null;
};

const resolveSourceModule = (
  importer: string,
  specifier: string
): string | null => {
  const basePath = path.resolve(path.dirname(importer), specifier);

  for (const candidate of [
    `${basePath}.ts`,
    path.join(basePath, "index.ts"),
    basePath,
  ]) {
    if (candidate.endsWith(".ts") && existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
};

const collectStartupPackages = (entry: string): Set<string> => {
  const packages = new Set<string>();
  const visited = new Set<string>();
  const pending = [entry];

  while (pending.length > 0) {
    const filePath = pending.pop();
    if (filePath === undefined || visited.has(filePath)) {
      continue;
    }
    visited.add(filePath);

    const sourceFile = createSourceFile(
      filePath,
      readFileSync(filePath, "utf8"),
      ScriptTarget.Latest
    );

    for (const statement of sourceFile.statements) {
      const specifier = getRuntimeSpecifier(statement);
      if (specifier === null) {
        continue;
      }

      if (!specifier.startsWith(".")) {
        packages.add(specifier);
        continue;
      }

      const resolved = resolveSourceModule(filePath, specifier);
      if (resolved) {
        pending.push(resolved);
      }
    }
  }

  return packages;
};

describe("CLI startup imports", () => {
  it("keeps the TypeScript compiler out of the static CLI import graph", () => {
    const startupPackages = collectStartupPackages(
      path.join(sourceDirectory, "bin.ts")
    );

    expect(startupPackages).toContain("commander");
    expect(startupPackages).not.toContain("typescript");
    expect(startupPackages).not.toContain("playwright-core");
  });

  it("still reaches the TypeScript compiler from the scan pipeline", () => {
    for (const entry of ["scan.ts", "scan-workspace.ts"]) {
      expect(
        collectStartupPackages(path.join(sourceDirectory, entry))
      ).toContain("typescript");
    }
  });
});
