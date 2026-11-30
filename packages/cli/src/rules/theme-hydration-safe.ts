import type { AuditRule } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import { findRootShells, type RootShellKind } from "./root-shells";
import { fail, notApplicable, pass } from "./rule-result";
import {
  findSourceMatch,
  getTextLineNumber,
  type SourceFile,
} from "./source-files";

const HTML_HYDRATION_PATTERN = /<html\b[^>]*\bsuppressHydrationWarning\b/;
const CLASS_THEME_PROVIDER_PATTERN =
  /<(?:ThemeProvider|NextThemesProvider)\b[^>]*\battribute=["'{]+class["'}]+/;

const DOCUMENT_SHELL_KINDS = new Set<RootShellKind>([
  "next-app-router",
  "react-router",
  "tanstack-start",
]);

/** Root shells that render the document element, primary module only. */
const findDocumentShells = async (
  project: ProjectDiscovery
): Promise<SourceFile[]> =>
  (await findRootShells(project))
    .filter((shell) => DOCUMENT_SHELL_KINDS.has(shell.kind))
    .map((shell) => shell.files[0])
    .filter((file): file is SourceFile => Boolean(file));

const themeHydrationSafeRule: AuditRule = {
  adapters: [
    "next-app-router",
    "next-hybrid-router",
    "react-router-framework",
    "tanstack-start",
  ],
  category: "foundation",
  confidence: "high",
  description:
    "Checks next-themes hydration safeguards in a Next App Router or TanStack Start document shell.",
  id: "theme-hydration-safe",
  maxScore: 2,
  run: async ({ project }) => {
    if (!project.dependencies["next-themes"]) {
      return notApplicable("next-themes is not installed in this app.");
    }

    const shells = await findDocumentShells(project);
    const [firstShell] = shells;

    if (!firstShell) {
      return notApplicable("No root document shell file was found.");
    }

    const unsafeShell = shells.find(
      (shell) => !HTML_HYDRATION_PATTERN.test(shell.content)
    );
    const hasHydrationSuppression = unsafeShell === undefined;
    const providerMatch = await findSourceMatch(
      project,
      CLASS_THEME_PROVIDER_PATTERN
    );

    if (hasHydrationSuppression && providerMatch) {
      return pass(
        "Root HTML suppresses expected theme hydration differences and the provider targets the class attribute.",
        firstShell.path,
        getTextLineNumber(firstShell.content, HTML_HYDRATION_PATTERN)
      );
    }

    const missing = [
      hasHydrationSuppression ? null : "suppressHydrationWarning on <html>",
      providerMatch ? null : 'ThemeProvider attribute="class"',
    ].filter((item): item is string => item !== null);

    return fail(
      `Unsafe theme hydration setup; missing ${missing.join(" and ")}.`,
      'Add suppressHydrationWarning to the root html element and configure next-themes with attribute="class".',
      { filePath: (unsafeShell ?? firstShell).path }
    );
  },
  severity: "warning",
  title: "theme hydration is configured safely",
};

export { themeHydrationSafeRule };
