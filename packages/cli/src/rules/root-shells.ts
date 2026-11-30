import path from "node:path";
import { compareCodeUnits } from "../deterministic-order";
import type { ProjectDiscovery } from "../discovery";
import {
  getProjectSourceFiles,
  readProjectSourceFile,
  type SourceFile,
} from "./source-files";

type RootShellKind =
  | "application"
  | "inertia"
  | "next-app-router"
  | "next-pages-router"
  | "react-router"
  | "tanstack-start";

/**
 * One document root of the app. `files` lists the existing modules that make
 * up the shell, primary module first: most shells are a single file, while
 * Inertia and plain client apps can split the shell across an entry and the
 * layout or App module it renders.
 */
interface RootShell {
  files: SourceFile[];
  kind: RootShellKind;
  label: string;
}

const HTML_ELEMENT_PATTERN = /<html\b/;
const HTML_MODULE_ENTRY_PATTERN =
  /<script\b(?=[^>]*\btype=["']module["'])[^>]*\bsrc=["']([^"']+)["'][^>]*>/i;
const LEADING_SLASH_PATTERN = /^\//;
const NEXT_LAYOUT_FILE_PATTERN = /^layout\.[jt]sx?$/;
const SCRIPT_FILE_PATTERN = /\.[cm]?[jt]sx?$/;
const SCRIPT_EXTENSIONS = ["tsx", "jsx", "ts", "js"] as const;
const INERTIA_SHELL_CANDIDATES = [
  "resources/js/app.tsx",
  "resources/js/app.jsx",
  "resources/js/ssr.tsx",
  "resources/js/layouts/app-layout.tsx",
  "resources/js/Layouts/AppLayout.tsx",
] as const;
const APPLICATION_SHELL_CANDIDATES = [
  "src/main.tsx",
  "src/main.jsx",
  "src/index.tsx",
  "src/index.jsx",
  "src/App.tsx",
  "src/App.jsx",
  "App.tsx",
  "App.jsx",
] as const;
const rootShellCache = new WeakMap<ProjectDiscovery, Promise<RootShell[]>>();

const withScriptExtensions = (directory: string, baseName: string): string[] =>
  SCRIPT_EXTENSIONS.map((extension) =>
    path.join(directory, `${baseName}.${extension}`)
  );

const readExistingFiles = async (
  project: ProjectDiscovery,
  candidates: readonly string[]
): Promise<SourceFile[]> => {
  const files: SourceFile[] = [];
  const seenPaths = new Set<string>();

  for (const candidate of candidates) {
    const resolvedPath = path.resolve(candidate);

    if (seenPaths.has(resolvedPath)) {
      continue;
    }

    seenPaths.add(resolvedPath);
    const file = await readProjectSourceFile(project, candidate);

    if (file) {
      files.push(file);
    }
  }

  return files;
};

const readFirstExistingFile = async (
  project: ProjectDiscovery,
  candidates: readonly string[]
): Promise<SourceFile | null> => {
  for (const candidate of candidates) {
    const file = await readProjectSourceFile(project, candidate);

    if (file) {
      return file;
    }
  }

  return null;
};

const isInsideDirectory = (directory: string, filePath: string): boolean => {
  const relativePath = path.relative(path.resolve(directory), filePath);
  return (
    relativePath !== "" &&
    !relativePath.startsWith("..") &&
    !path.isAbsolute(relativePath)
  );
};

const getPathDepth = (directory: string, filePath: string): number =>
  path.relative(path.resolve(directory), filePath).split(path.sep).length;

/**
 * Every App Router layout that renders the `<html>` element is a root layout:
 * `app/layout.tsx`, route-group roots such as `app/(shop)/layout.tsx`, and
 * dynamic roots such as `app/[locale]/layout.tsx`. Shallower layouts sort
 * first so the conventional root layout leads the evidence.
 */
const findNextRootLayouts = async (
  project: ProjectDiscovery,
  appDir: string
): Promise<SourceFile[]> => {
  const layouts = (await getProjectSourceFiles(project)).filter(
    (file) =>
      NEXT_LAYOUT_FILE_PATTERN.test(path.basename(file.path)) &&
      isInsideDirectory(appDir, path.resolve(file.path)) &&
      HTML_ELEMENT_PATTERN.test(file.content)
  );

  if (layouts.length > 0) {
    return layouts.sort(
      (left, right) =>
        getPathDepth(appDir, path.resolve(left.path)) -
          getPathDepth(appDir, path.resolve(right.path)) ||
        compareCodeUnits(left.path, right.path)
    );
  }

  const conventionalLayout = await readFirstExistingFile(
    project,
    withScriptExtensions(appDir, "layout")
  );
  return conventionalLayout ? [conventionalLayout] : [];
};

/** The module script `index.html` loads, when it is an owned script file. */
const getHtmlEntryPath = async (
  project: ProjectDiscovery
): Promise<string | null> => {
  const html = await readProjectSourceFile(
    project,
    path.join(project.rootDir, "index.html")
  );
  const source = html?.content.match(HTML_MODULE_ENTRY_PATTERN)?.[1];

  if (!(source && SCRIPT_FILE_PATTERN.test(source))) {
    return null;
  }

  return path.join(project.rootDir, source.replace(LEADING_SLASH_PATTERN, ""));
};

const findApplicationShell = async (
  project: ProjectDiscovery
): Promise<RootShell | null> => {
  const htmlEntryPath = await getHtmlEntryPath(project);
  const candidates = [
    htmlEntryPath,
    project.paths.viteEntry,
    ...APPLICATION_SHELL_CANDIDATES.map((candidate) =>
      path.join(project.rootDir, candidate)
    ),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const files = await readExistingFiles(project, candidates);

  return files.length > 0
    ? { files, kind: "application", label: "application" }
    : null;
};

const pushSingleFileShell = async (
  shells: RootShell[],
  project: ProjectDiscovery,
  shell: Omit<RootShell, "files">,
  candidates: readonly string[]
): Promise<void> => {
  const file = await readFirstExistingFile(project, candidates);

  if (file) {
    shells.push({ ...shell, files: [file] });
  }
};

const loadRootShells = async (
  project: ProjectDiscovery
): Promise<RootShell[]> => {
  const { appDir, inertiaPagesDir, pagesDir, reactRouterRoot, routesDir } =
    project.paths;
  const shells: RootShell[] = [];

  if (project.versions.next && appDir) {
    for (const layout of await findNextRootLayouts(project, appDir)) {
      shells.push({
        files: [layout],
        kind: "next-app-router",
        label: "App Router",
      });
    }
  }

  if (project.versions.next && pagesDir) {
    await pushSingleFileShell(
      shells,
      project,
      { kind: "next-pages-router", label: "Pages Router" },
      withScriptExtensions(pagesDir, "_app")
    );
  }

  if (project.versions.tanstackStart && routesDir) {
    await pushSingleFileShell(
      shells,
      project,
      { kind: "tanstack-start", label: "TanStack Start root route" },
      withScriptExtensions(routesDir, "__root")
    );
  }

  if (reactRouterRoot) {
    await pushSingleFileShell(
      shells,
      project,
      { kind: "react-router", label: "React Router root module" },
      [reactRouterRoot]
    );
  }

  if (project.versions.inertia && inertiaPagesDir) {
    const files = await readExistingFiles(
      project,
      INERTIA_SHELL_CANDIDATES.map((candidate) =>
        path.join(project.rootDir, candidate)
      )
    );

    if (files.length > 0) {
      shells.push({ files, kind: "inertia", label: "Inertia app shell" });
    }
  }

  if (shells.length > 0) {
    return shells;
  }

  const applicationShell = await findApplicationShell(project);
  return applicationShell ? [applicationShell] : [];
};

/**
 * The application's root shells, discovered once per project so every
 * shell-scoped rule agrees on what "the app shell" is.
 */
const findRootShells = (project: ProjectDiscovery): Promise<RootShell[]> => {
  const cachedShells = rootShellCache.get(project);

  if (cachedShells) {
    return cachedShells;
  }

  const shells = loadRootShells(project);
  rootShellCache.set(project, shells);
  return shells;
};

export type { RootShell, RootShellKind };
export { findRootShells };
