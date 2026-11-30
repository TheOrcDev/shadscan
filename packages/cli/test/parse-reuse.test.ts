import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuleFixture } from "./rule-fixture";

const { parsedFileNames } = vi.hoisted(() => ({
  parsedFileNames: [] as string[],
}));

vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("typescript")>();
  const createSourceFile: typeof actual.createSourceFile = (
    fileName,
    ...rest
  ) => {
    parsedFileNames.push(fileName);
    return actual.createSourceFile(fileName, ...rest);
  };

  return { ...actual, createSourceFile, default: actual };
});

const { ScriptKind } = await import("typescript");
const { getParsedSourceFile, parseProjectSourceFiles } = await import(
  "../src/ast"
);
const { discoverProject } = await import("../src/discovery");
const { getProjectSourceFiles } = await import("../src/rules/source-files");
const { scanProject } = await import("../src/scan");

const cleanupPaths: (() => Promise<void>)[] = [];

afterEach(async () => {
  parsedFileNames.length = 0;
  for (const cleanup of cleanupPaths.splice(0)) {
    await cleanup();
  }
});

const createNextFixture = async () => {
  const fixture = await createRuleFixture({
    cmdk: "1.1.1",
    next: "16.0.0",
    react: "19.2.4",
    sonner: "2.0.7",
  });
  cleanupPaths.push(fixture.cleanup);
  await fixture.write(
    "app/layout.tsx",
    [
      'import { Toaster } from "@/components/ui/sonner";',
      'import { CommandMenu } from "@/components/command-menu";',
      "",
      'export const metadata = { title: "App", description: "Demo app" };',
      "",
      "export default function RootLayout({ children }: { children: React.ReactNode }) {",
      "  return (",
      '    <html lang="en">',
      "      <body>",
      "        <CommandMenu />",
      "        {children}",
      "        <Toaster />",
      "      </body>",
      "    </html>",
      "  );",
      "}",
      "",
    ].join("\n")
  );
  await fixture.write(
    "app/posts/[id]/page.tsx",
    [
      "export default async function Page({ params }: { params: Promise<{ id: string }> }) {",
      "  const { id } = await params;",
      '  const response = await fetch("/posts/" + id, { cache: "no-store" });',
      "  const post = await response.json();",
      '  return <button className="outline-none">{post.title}</button>;',
      "}",
      "",
    ].join("\n")
  );
  await fixture.write(
    "components/command-menu.tsx",
    [
      'import { Command, CommandInput } from "cmdk";',
      "",
      "export function CommandMenu() {",
      "  return (",
      "    <Command>",
      '      <CommandInput placeholder="Search" />',
      "    </Command>",
      "  );",
      "}",
      "",
    ].join("\n")
  );
  await fixture.write(
    "components/ui/sonner.tsx",
    [
      'import { Toaster as Sonner } from "sonner";',
      "",
      "export const Toaster = () => <Sonner />;",
      "",
    ].join("\n")
  );
  return fixture;
};

describe("parsed source reuse", () => {
  it("shares one cached AST per indexed file", async () => {
    const fixture = await createNextFixture();
    const project = await discoverProject(fixture.rootDir);
    const [sourceFile] = (await getProjectSourceFiles(project)).filter((file) =>
      file.path.endsWith("command-menu.tsx")
    );

    if (!sourceFile) {
      throw new Error("Expected the command menu fixture to be indexed.");
    }

    const parsedFiles = await parseProjectSourceFiles(project);
    const indexedParse = parsedFiles.find(
      (file) => file.filePath === sourceFile.path
    );

    expect(getParsedSourceFile(sourceFile)).toBe(indexedParse);
    expect(getParsedSourceFile(sourceFile, ScriptKind.TSX)).toBe(indexedParse);

    const alternateParse = getParsedSourceFile(sourceFile, ScriptKind.TS);
    expect(alternateParse).not.toBe(indexedParse);
    expect(getParsedSourceFile(sourceFile, ScriptKind.TS)).not.toBe(
      alternateParse
    );
  });

  it("parses each indexed TSX file once during a full scan", async () => {
    const fixture = await createNextFixture();

    await scanProject(fixture.rootDir);

    const fixtureFiles = [
      "app/layout.tsx",
      "app/posts/[id]/page.tsx",
      "components/command-menu.tsx",
      "components/ui/sonner.tsx",
    ].map((filePath) => path.join(fixture.rootDir, filePath));
    const parseCounts = Object.fromEntries(
      fixtureFiles.map((filePath) => [
        path.relative(fixture.rootDir, filePath),
        parsedFileNames.filter(
          (fileName) => path.resolve(fileName) === path.resolve(filePath)
        ).length,
      ])
    );

    expect(parseCounts).toEqual({
      "app/layout.tsx": 1,
      "app/posts/[id]/page.tsx": 1,
      "components/command-menu.tsx": 1,
      "components/ui/sonner.tsx": 1,
    });
  });
});
