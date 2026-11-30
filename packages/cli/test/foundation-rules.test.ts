import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runAudit } from "../src/audit";
import { componentsAliasesResolveRule } from "../src/rules/components-aliases-resolve";
import { metadataTitleDescriptionCompleteRule } from "../src/rules/metadata-title-description-complete";
import { noStarterCopyRule } from "../src/rules/no-starter-copy";
import { socialPreviewPresentRule } from "../src/rules/social-preview-present";
import { themeHydrationSafeRule } from "../src/rules/theme-hydration-safe";
import { themeProviderMountedInShellRule } from "../src/rules/theme-provider-mounted-in-shell";
import { createRuleFixture, runRule } from "./rule-fixture";

describe("foundation rules", () => {
  it("checks that shadcn aliases match configured path mappings", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({ aliases: { components: "@/components" } })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } })
      );
      await fixture.write(
        "components/Button.tsx",
        "export function Button() { return <button />; }"
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("pass");

      await fixture.write(
        "tsconfig.json",
        JSON.stringify({ compilerOptions: { paths: { "~/*": ["./*"] } } })
      );

      const finding = await runRule(
        fixture.rootDir,
        componentsAliasesResolveRule
      );
      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.message).toContain(
        "components (@/components)"
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("resolves inherited path mappings only when their targets exist", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({
          aliases: {
            ui: "@/components/ui",
            utils: "@/lib/utils",
          },
        })
      );
      await fixture.write(
        "config/tsconfig.base.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["../src/*"] } },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({ extends: "./config/tsconfig.base.json" })
      );
      await fixture.write(
        "src/components/ui/Button.tsx",
        "export function Button() { return <button />; }"
      );
      await fixture.write(
        "src/lib/utils.ts",
        "export const cn = (...values: string[]) => values.join(' ');"
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("pass");

      await fixture.write(
        "config/tsconfig.base.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["../missing/*"] } },
        })
      );

      const finding = await runRule(
        fixture.rootDir,
        componentsAliasesResolveRule
      );

      expect(finding.status).toBe("fail");
      expect(finding.evidence[0]?.message).toContain("ui (@/components/ui)");
    } finally {
      await fixture.cleanup();
    }
  });

  it("follows solution-style tsconfig references to their path mappings", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({
          aliases: { components: "@/components", utils: "@/lib/utils" },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          files: [],
          references: [
            { path: "./tsconfig.node.json" },
            { path: "./tsconfig.app.json" },
          ],
        })
      );
      await fixture.write(
        "tsconfig.node.json",
        JSON.stringify({ include: ["vite.config.ts"] })
      );
      await fixture.write(
        "tsconfig.app.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["./src/*"] } },
          include: ["src"],
        })
      );
      await fixture.write(
        "src/components/Button.tsx",
        "export function Button() { return <button />; }"
      );
      await fixture.write(
        "src/lib/utils.ts",
        "export const cn = (...values: string[]) => values.join(' ');"
      );

      const finding = await runRule(
        fixture.rootDir,
        componentsAliasesResolveRule
      );

      expect(finding.status).toBe("pass");
      expect(finding.evidence[0]?.filePath).toBe("tsconfig.app.json");

      await fixture.write(
        "tsconfig.app.json",
        JSON.stringify({ include: ["src"] })
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("prefers root path mappings and confines referenced configs", async () => {
    const fixture = await createRuleFixture();
    const outsideRoot = await mkdtemp(
      path.join(tmpdir(), "shadscan-alias-reference-outside-")
    );

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({ aliases: { components: "@/components" } })
      );
      await fixture.write(
        "components/Button.tsx",
        "export function Button() { return <button />; }"
      );
      await writeFile(
        path.join(outsideRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { paths: { "@/*": [`${fixture.rootDir}/*`] } },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          files: [],
          references: [{ path: outsideRoot }],
        })
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("fail");

      await fixture.write(
        "tsconfig.app.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["./missing/*"] } },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["./*"] } },
          references: [{ path: "./tsconfig.app.json" }],
        })
      );

      const finding = await runRule(
        fixture.rootDir,
        componentsAliasesResolveRule
      );

      expect(finding.status).toBe("pass");
      expect(finding.evidence[0]?.filePath).toBe("tsconfig.json");
    } finally {
      await Promise.all([
        fixture.cleanup(),
        rm(outsideRoot, { force: true, recursive: true }),
      ]);
    }
  });

  it("accepts unused shadcn aliases covered by an existing wildcard root", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({
          aliases: {
            hooks: "@/hooks",
          },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } })
      );
      await fixture.write(
        "app/page.tsx",
        "export default function Page() { return <main />; }"
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("confines alias resolution and extended configs to the scan boundary", async () => {
    const fixture = await createRuleFixture();
    const outsideRoot = await mkdtemp(
      path.join(tmpdir(), "shadscan-alias-outside-")
    );

    try {
      await fixture.write(
        "components.json",
        JSON.stringify({ aliases: { components: "@/components" } })
      );
      await mkdir(path.join(outsideRoot, "components"), { recursive: true });
      await writeFile(
        path.join(outsideRoot, "components", "Button.tsx"),
        "export function Button() { return <button />; }"
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { paths: { "@/*": [`${outsideRoot}/*`] } },
        })
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("fail");

      await writeFile(
        path.join(outsideRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            paths: { "@/*": [`${fixture.rootDir}/*`] },
          },
        })
      );
      await fixture.write(
        "tsconfig.json",
        JSON.stringify({ extends: path.join(outsideRoot, "tsconfig.json") })
      );
      await fixture.write(
        "components/Button.tsx",
        "export function Button() { return <button />; }"
      );

      expect(
        (await runRule(fixture.rootDir, componentsAliasesResolveRule)).status
      ).toBe("fail");
    } finally {
      await Promise.all([
        fixture.cleanup(),
        rm(outsideRoot, { force: true, recursive: true }),
      ]);
    }
  });

  it("allows monorepo aliases inside an explicit source boundary", async () => {
    const sourceRoot = await mkdtemp(
      path.join(tmpdir(), "shadscan-alias-source-")
    );
    const projectRoot = path.join(sourceRoot, "apps", "web");

    try {
      await mkdir(path.join(sourceRoot, "shared", "ui"), { recursive: true });
      await mkdir(projectRoot, { recursive: true });
      await writeFile(
        path.join(projectRoot, "package.json"),
        JSON.stringify({ dependencies: { react: "19.2.4" } })
      );
      await writeFile(
        path.join(projectRoot, "components.json"),
        JSON.stringify({ aliases: { ui: "@/shared/ui" } })
      );
      await writeFile(
        path.join(projectRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { paths: { "@/*": ["../../*"] } },
        })
      );
      await writeFile(
        path.join(sourceRoot, "shared", "ui", "Button.tsx"),
        "export function Button() { return <button />; }"
      );

      const report = await runAudit(projectRoot, {
        filesystemRoot: sourceRoot,
        rules: [componentsAliasesResolveRule],
      });
      expect(report.findings[0]?.status).toBe("pass");
    } finally {
      await rm(sourceRoot, { force: true, recursive: true });
    }
  });

  it("requires the theme provider to be mounted in the app shell", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      "next-themes": "0.4.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          import { ThemeProvider } from "@/components/theme-provider";
          export default function Layout({ children }: { children: React.ReactNode }) {
            return <html><body><ThemeProvider>{children}</ThemeProvider></body></html>;
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, themeProviderMountedInShellRule)).status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }"
      );

      expect(
        (await runRule(fixture.rootDir, themeProviderMountedInShellRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("recognizes a theme provider mounted in Pages Router _app", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      "next-themes": "0.4.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "pages/_app.tsx",
        'import { ThemeProvider } from "@/components/theme-provider"; export default function App({ Component, pageProps }) { return <ThemeProvider><Component {...pageProps} /></ThemeProvider>; }'
      );

      expect(
        (await runRule(fixture.rootDir, themeProviderMountedInShellRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("checks Next theme hydration safeguards", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      "next-themes": "0.4.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html suppressHydrationWarning><body>{children}</body></html>; }"
      );
      await fixture.write(
        "components/theme-provider.tsx",
        'export function ThemeProvider({ children }) { return <NextThemesProvider attribute="class">{children}</NextThemesProvider>; }'
      );

      expect(
        (await runRule(fixture.rootDir, themeHydrationSafeRule)).status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }"
      );

      expect(
        (await runRule(fixture.rootDir, themeHydrationSafeRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires complete title and description metadata", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          export const metadata = {
            title: "Acme dashboard",
            description: "Manage Acme projects",
          };
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { title: "Acme" }; export default function Layout() { return <html />; }'
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not report metadata fields missing when an object spread may provide them", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          import { sharedMetadata } from "@/lib/metadata";
          export const metadata = { ...sharedMetadata };
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );
      await fixture.write(
        "lib/metadata.ts",
        `
          export const sharedMetadata = {
            title: { default: siteConfig.title, template: "%s | Acme" },
            description: siteConfig.description,
          };
        `
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        `
          import { sharedMetadata } from "@/lib/metadata";
          export const metadata = { ...sharedMetadata, description: "" };
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("evaluates Next metadata through the route hierarchy", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          export const metadata = {
            title: "Acme",
            description: "Acme projects",
          };
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );
      await fixture.write(
        "app/blog/[slug]/page.tsx",
        `
          export async function generateMetadata() {
            const post = await getPost();
            return { title: post.title, openGraph: { title: post.title } };
          }
          export default function Page() { return <main />; }
        `
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "app/blog/[slug]/page.tsx",
        `
          export async function generateMetadata() {
            return { title: "Blog", description: "" };
          }
          export default function Page() { return <main />; }
        `
      );
      const emptyOverride = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(emptyOverride.status).toBe("fail");
      expect(emptyOverride.evidence[0]?.filePath).toContain(
        "app/blog/[slug]/page.tsx"
      );

      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { title: "Acme" }; export default function Layout({ children }) { return <html>{children}</html>; }'
      );
      const incompleteRoot = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(incompleteRoot.status).toBe("fail");
      expect(incompleteRoot.evidence[0]?.filePath).toContain("app/layout.tsx");
    } finally {
      await fixture.cleanup();
    }
  });

  it("supports complete page metadata without a root metadata export", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        "export default function Layout({ children }) { return <html>{children}</html>; }"
      );
      await fixture.write(
        "app/page.tsx",
        'export const metadata = { title: "Home", description: "Acme home" }; export default function Page() { return <main />; }'
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("analyzes root metadata published through an export declaration", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });
    const layoutBody =
      "export default function Layout({ children }) { return <html>{children}</html>; }";

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          const metadata = { title: "Acme", description: "Acme projects" };
          export { metadata };
          ${layoutBody}
        `
      );
      const localExport = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(localExport.status).toBe("pass");
      expect(localExport.evidence[0]?.filePath).toContain("app/layout.tsx");

      await fixture.write(
        "app/layout.tsx",
        `
          const siteMetadata = { title: "Acme" };
          export { siteMetadata as metadata };
          ${layoutBody}
        `
      );
      const incompleteLocal = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(incompleteLocal.status).toBe("fail");
      expect(incompleteLocal.evidence[0]?.message).toContain("description");
    } finally {
      await fixture.cleanup();
    }
  });

  it("resolves root metadata re-exported from a project module", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });
    const layoutBody =
      "export default function Layout({ children }) { return <html>{children}</html>; }";

    try {
      await fixture.write(
        "app/layout.tsx",
        `export { metadata } from "@/lib/seo";\n${layoutBody}`
      );
      await fixture.write(
        "lib/seo.ts",
        'export const metadata = { title: "Acme", description: "Acme projects" };'
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "lib/seo.ts",
        'export const metadata = { title: "Acme", description: "" };'
      );
      const emptyTarget = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(emptyTarget.status).toBe("fail");
      expect(emptyTarget.evidence[0]?.message).toContain("description");
      expect(emptyTarget.evidence[0]?.filePath).toContain("app/layout.tsx");

      // Aliased re-export through a chain of project modules.
      await fixture.write(
        "app/layout.tsx",
        `export { siteMetadata as metadata } from "../lib/seo";\n${layoutBody}`
      );
      await fixture.write(
        "lib/seo.ts",
        'export { baseMetadata as siteMetadata } from "./base";'
      );
      await fixture.write(
        "lib/base.ts",
        'const baseMetadata = { title: "Acme" };\nexport { baseMetadata };'
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("fail");

      // An imported binding published with a bare export declaration.
      await fixture.write(
        "app/layout.tsx",
        `import { siteMetadata } from "@/lib/seo";\nexport { siteMetadata as metadata };\n${layoutBody}`
      );
      await fixture.write(
        "lib/seo.ts",
        'export const siteMetadata = { title: "Acme", description: "Acme projects" };'
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        `export { generateMetadata } from "@/lib/seo";\n${layoutBody}`
      );
      await fixture.write(
        "lib/seo.ts",
        'export async function generateMetadata() { return { title: "Acme" }; }'
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("treats unresolved metadata re-exports as unknown rather than missing", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          export { metadata } from "@acme/seo";
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );
      const packageExport = await runRule(
        fixture.rootDir,
        metadataTitleDescriptionCompleteRule
      );
      expect(packageExport.status).toBe("pass");
      expect(packageExport.evidence[0]?.filePath).toContain("app/layout.tsx");

      await fixture.write(
        "app/layout.tsx",
        `
          import { siteConfig } from "@/lib/site";
          const metadata = siteConfig.metadata;
          export { metadata };
          export default function Layout({ children }) { return <html>{children}</html>; }
        `
      );
      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("accepts dynamic values in Pages Router next/head markup", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "pages/posts/[slug].tsx",
        `
          import Head from "next/head";
          export default function Post({ post }) {
            return (
              <Head>
                <title>{post.title}</title>
                <meta name="description" content={post.excerpt} />
                <meta property="og:image" content={post.image} />
              </Head>
            );
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("pass");
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "pages/posts/[slug].tsx",
        `
          import Head from "next/head";
          export default function Post({ post }) {
            return (
              <Head>
                <title>{post.title}</title>
                <meta name="description" content="" />
                <meta property="og:image" content="" />
              </Head>
            );
          }
        `
      );

      expect(
        (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
          .status
      ).toBe("fail");
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("fail");

      for (const emptyExpression of [
        "{undefined}",
        "{null}",
        '{""}',
        "{ '' }",
      ]) {
        await fixture.write(
          "pages/posts/[slug].tsx",
          `
            import Head from "next/head";
            export default function Post() {
              return (
                <Head>
                  <title>Home</title>
                  <meta name="description" content=${emptyExpression} />
                  <meta property="og:image" content=${emptyExpression} />
                </Head>
              );
            }
          `
        );

        expect(
          (await runRule(fixture.rootDir, metadataTitleDescriptionCompleteRule))
            .status
        ).toBe("fail");
        expect(
          (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
        ).toBe("fail");
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it("detects image-backed social previews", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { openGraph: { images: ["/share.png"] } }; export default function Layout() { return <html />; }'
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { title: "No image" }; export default function Layout() { return <html />; }'
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("fail");
    } finally {
      await fixture.cleanup();
    }
  });

  it("only pairs social metadata objects with their own images", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "app/layout.tsx",
        `
          export const metadata = { openGraph: { title: "Acme" } };
          const gallery = { images: ["/one.png", "/two.png"] };
          export default function Layout() { return <html>{gallery.images.length}</html>; }
        `
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("fail");

      await fixture.write(
        "app/layout.tsx",
        `
          export const metadata = {
            openGraph: { title: "Acme", siteName: { label: "Acme" }, images: [{ url: "/share.png" }] },
          };
          export default function Layout() { return <html />; }
        `
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { openGraph: { images: ["/share.png"] } as const }; export default function Layout() { return <html />; }'
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("pass");

      await fixture.write(
        "app/layout.tsx",
        'export const metadata = { twitter: { images: ["/share.png"] } satisfies Twitter }; export default function Layout() { return <html />; }'
      );
      expect(
        (await runRule(fixture.rootDir, socialPreviewPresentRule)).status
      ).toBe("pass");
    } finally {
      await fixture.cleanup();
    }
  });

  it("does not treat lowercase prose about starters as starter copy", async () => {
    const fixture = await createRuleFixture({
      next: "16.2.6",
      react: "19.2.4",
    });

    try {
      await fixture.write(
        "src/app/blog/page.tsx",
        "export default function Page() { return <p>We moved off create next app and welcome to vite fans.</p>; }"
      );
      expect((await runRule(fixture.rootDir, noStarterCopyRule)).status).toBe(
        "pass"
      );

      await fixture.write(
        "src/app/layout.tsx",
        'export const metadata = { title: "Create Next App", description: "Generated by create next app" };'
      );
      expect((await runRule(fixture.rootDir, noStarterCopyRule)).status).toBe(
        "fail"
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("flags recognizable framework starter copy", async () => {
    const fixture = await createRuleFixture();

    try {
      await fixture.write(
        "src/App.tsx",
        "export function App() { return <h1>Welcome to Vite + React</h1>; }"
      );
      expect((await runRule(fixture.rootDir, noStarterCopyRule)).status).toBe(
        "fail"
      );

      await fixture.write(
        "src/App.tsx",
        "export function App() { return <h1>Acme projects</h1>; }"
      );
      expect((await runRule(fixture.rootDir, noStarterCopyRule)).status).toBe(
        "pass"
      );
    } finally {
      await fixture.cleanup();
    }
  });
});
