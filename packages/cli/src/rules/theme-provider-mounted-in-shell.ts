import path from "node:path";
import { parseProjectSourceFiles } from "../ast";
import type { AuditContext, AuditRule } from "../audit";
import { findAstroDocumentShells } from "./astro-mounts";
import { getProjectModuleResolver } from "./module-resolution";
import { findRootShells } from "./root-shells";
import { fail, notApplicable, pass } from "./rule-result";
import { getTextLineNumber, type SourceFile } from "./source-files";
import {
  findThroughRenderedLocalComponents,
  type LocalImportContext,
  parseSourceFile,
} from "./toast-runtime";

const THEME_PROVIDER_JSX_PATTERN =
  /<(?:ThemeProvider|NextThemesProvider)(?:\s|>)/;

interface ThemeProviderMount {
  filePath: string;
  line: number;
}

const createLocalImportContext = async (
  context: AuditContext
): Promise<LocalImportContext> => {
  const { filesystemRoot, project } = context;
  const parsedFiles = await parseProjectSourceFiles(project);

  return {
    filesByPath: new Map(
      parsedFiles.map((file) => [
        path.resolve(file.filePath),
        {
          file: { content: file.content, path: file.filePath },
          sourceFile: file.sourceFile,
        },
      ])
    ),
    project,
    resolver: await getProjectModuleResolver(project, filesystemRoot),
  };
};

/**
 * Finds the theme provider in the shell itself or in a local wrapper the
 * shell renders, such as `<Providers>` from `components/providers.tsx`.
 */
const findThemeProviderMount = async (
  shell: SourceFile,
  getLocalImportContext: () => Promise<LocalImportContext>
): Promise<ThemeProviderMount | null> => {
  const shellLine = getTextLineNumber(
    shell.content,
    THEME_PROVIDER_JSX_PATTERN
  );

  if (shellLine !== undefined) {
    return { filePath: shell.path, line: shellLine };
  }

  const localImportContext = await getLocalImportContext();
  const parsedShell =
    localImportContext.filesByPath.get(path.resolve(shell.path)) ??
    parseSourceFile(shell);

  return findThroughRenderedLocalComponents(
    parsedShell,
    localImportContext,
    ({ file }) => {
      const line = getTextLineNumber(file.content, THEME_PROVIDER_JSX_PATTERN);
      return line === undefined ? null : { filePath: file.path, line };
    }
  );
};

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
    let localImportContext: Promise<LocalImportContext> | undefined;
    const getLocalImportContext = (): Promise<LocalImportContext> => {
      localImportContext ??= createLocalImportContext(context);
      return localImportContext;
    };
    let inspectedShells = 0;
    let passingPath: string | null = null;
    let passingLine: number | undefined;

    for (const rootShell of shells) {
      const [shell] = rootShell.files;

      if (!shell) {
        continue;
      }

      inspectedShells += 1;
      const mount = await findThemeProviderMount(shell, getLocalImportContext);

      if (!mount) {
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

      passingPath ??= mount.filePath;
      passingLine ??= mount.line;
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
