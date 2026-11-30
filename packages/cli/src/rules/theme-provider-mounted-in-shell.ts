import type { AuditRule } from "../audit";
import { findAstroDocumentShells } from "./astro-mounts";
import { findRootShells } from "./root-shells";
import { fail, notApplicable, pass } from "./rule-result";
import { getTextLineNumber } from "./source-files";

const THEME_PROVIDER_JSX_PATTERN =
  /<(?:ThemeProvider|NextThemesProvider)(?:\s|>)/;

const themeProviderMountedInShellRule: AuditRule = {
  adapters: ["core"],
  category: "foundation",
  confidence: "high",
  description:
    "Checks whether a theme provider is rendered by the application shell.",
  id: "theme-provider-mounted-in-shell",
  maxScore: 3,
  run: async (context) => {
    if (context.project.versions.astro && context.project.paths.astroPagesDir) {
      const shells = await findAstroDocumentShells(context.project);
      const mountedShell = shells.find((shell) =>
        THEME_PROVIDER_JSX_PATTERN.test(shell.content)
      );

      if (mountedShell) {
        return pass(
          "Theme provider is mounted in the Astro document shell.",
          mountedShell.path,
          getTextLineNumber(mountedShell.content, THEME_PROVIDER_JSX_PATTERN)
        );
      }

      if (shells[0]) {
        return fail(
          "The Astro document shell does not render a theme provider.",
          "Render ThemeProvider as an island near the document root so every page receives consistent theme state.",
          {
            filePath: shells[0].path,
            roast:
              "The theme provider exists spiritually. The component tree remains unconvinced.",
          }
        );
      }
    }

    const shells = await findRootShells(context.project);
    let inspectedShells = 0;
    let passingPath: string | null = null;
    let passingLine: number | undefined;

    for (const rootShell of shells) {
      const [shell] = rootShell.files;

      if (!shell) {
        continue;
      }

      inspectedShells += 1;
      const line = getTextLineNumber(shell.content, THEME_PROVIDER_JSX_PATTERN);

      if (line === undefined) {
        return fail(
          `The ${rootShell.label} shell does not render a theme provider.`,
          "Render ThemeProvider near the root so every route receives consistent theme state.",
          {
            filePath: shell.path,
            roast:
              "The theme provider exists spiritually. The component tree remains unconvinced.",
          }
        );
      }

      passingPath ??= shell.path;
      passingLine ??= line;
    }

    if (inspectedShells === 0) {
      return notApplicable("No supported application shell file was found.");
    }

    return pass(
      inspectedShells > 1
        ? "Theme provider is mounted in every application shell."
        : "Theme provider is mounted in the app shell.",
      passingPath ?? undefined,
      passingLine
    );
  },
  severity: "warning",
  title: "theme provider mounted in app shell",
};

export { themeProviderMountedInShellRule };
