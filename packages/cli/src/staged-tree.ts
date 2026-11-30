import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ProjectDiscoveryError } from "./discovery";

/**
 * Git hooks may receive repository paths relative to the hook's working
 * directory, for example `GIT_INDEX_FILE` during `git commit <pathspec>`.
 * They are made absolute so Git resolves the same index from any directory.
 */
const GIT_PATH_VARIABLES = [
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_WORK_TREE",
] as const;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const INDEX_ENTRY_PATTERN = /^(\d{6}) ([0-9a-f]{40,64}) (\d)\t([\s\S]+)$/u;
const PATH_SEGMENT_SEPARATOR_PATTERN = /[\\/]/u;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/u;
const LINE_FEED = 0x0a;

interface StagedTree {
  /** Removes the exported tree. Safe to call more than once. */
  cleanup: () => Promise<void>;
  /** The requested project path inside the exported tree. */
  projectPath: string;
  /** The exported repository root. */
  rootDir: string;
}

interface StagedIndexEntry {
  objectId: string;
  path: string;
}

interface ExportStagedTreeOptions {
  cwd?: string;
  environment?: NodeJS.ProcessEnv;
}

const stagedContentError = (message: string): ProjectDiscoveryError =>
  new ProjectDiscoveryError(message);

const createGitEnvironment = (
  environment: NodeJS.ProcessEnv,
  cwd: string
): NodeJS.ProcessEnv => {
  const gitEnvironment: NodeJS.ProcessEnv = { ...environment };

  for (const name of GIT_PATH_VARIABLES) {
    const value = gitEnvironment[name];

    if (value && !path.isAbsolute(value)) {
      gitEnvironment[name] = path.resolve(cwd, value);
    }
  }

  return gitEnvironment;
};

const runGit = (
  args: readonly string[],
  cwd: string,
  environment: NodeJS.ProcessEnv
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      env: environment,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.once("error", () => {
      reject(stagedContentError("--staged requires Git to be installed."));
    });
    child.once("close", (exitCode) => {
      if (exitCode === 0) {
        resolve(Buffer.concat(chunks));
        return;
      }

      reject(
        stagedContentError(
          "--staged requires a project inside a Git worktree with a readable index."
        )
      );
    });
  });

const isSafeIndexPath = (entryPath: string): boolean => {
  if (
    entryPath.startsWith("/") ||
    WINDOWS_DRIVE_PATTERN.test(entryPath) ||
    entryPath.includes("\0")
  ) {
    return false;
  }

  return entryPath
    .split(PATH_SEGMENT_SEPARATOR_PATTERN)
    .every(
      (segment) =>
        segment !== "" &&
        segment !== "." &&
        segment !== ".." &&
        segment.toLowerCase() !== ".git"
    );
};

const isWithin = (root: string, candidate: string): boolean => {
  const relativePath = path.relative(root, candidate);

  return (
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
};

const parseIndexEntries = (output: Buffer): StagedIndexEntry[] => {
  const entries: StagedIndexEntry[] = [];

  for (const record of output.toString("utf8").split("\0")) {
    if (!record) {
      continue;
    }

    const match = INDEX_ENTRY_PATTERN.exec(record);

    if (!match) {
      throw stagedContentError("The Git index could not be read.");
    }

    const [, mode, objectId, stage, entryPath] = match;

    if (stage !== "0") {
      throw stagedContentError(
        "--staged cannot scan an index with unresolved merge conflicts."
      );
    }

    // Symlinks and submodules are not exported: their targets are not staged
    // file content, and the source scan does not follow symbolic links.
    if (!(mode && objectId && entryPath && REGULAR_FILE_MODES.has(mode))) {
      continue;
    }

    if (!isSafeIndexPath(entryPath)) {
      throw stagedContentError("The Git index contains an unsafe path.");
    }

    entries.push({ objectId, path: entryPath });
  }

  return entries;
};

/**
 * Incrementally parses `git cat-file --batch` output, which frames every
 * object as `<id> <type> <size>\n<content>\n`, into complete blob bodies.
 */
const createBlobBatchParser = () => {
  let pending: Buffer = Buffer.alloc(0);
  let bodyLength: number | null = null;

  const readHeader = (): boolean => {
    const headerEnd = pending.indexOf(LINE_FEED);

    if (headerEnd === -1) {
      return false;
    }

    const [, type, size] = pending
      .subarray(0, headerEnd)
      .toString("utf8")
      .split(" ");

    if (type !== "blob" || size === undefined) {
      throw stagedContentError("A staged file could not be read.");
    }

    bodyLength = Number(size);
    pending = pending.subarray(headerEnd + 1);
    return true;
  };

  return (chunk: Buffer): Buffer[] => {
    const blobs: Buffer[] = [];
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);

    while (bodyLength !== null || readHeader()) {
      const length = bodyLength as number;

      if (pending.length < length + 1) {
        break;
      }

      blobs.push(pending.subarray(0, length));
      pending = pending.subarray(length + 1);
      bodyLength = null;
    }

    return blobs;
  };
};

/**
 * Streams raw staged blobs with `git cat-file --batch`. Raw blobs skip
 * checkout filters, so no configured smudge or LFS program runs.
 */
const writeStagedBlobs = async ({
  entries,
  environment,
  gitRoot,
  rootDir,
}: {
  entries: readonly StagedIndexEntry[];
  environment: NodeJS.ProcessEnv;
  gitRoot: string;
  rootDir: string;
}): Promise<void> => {
  if (entries.length === 0) {
    return;
  }

  const child = spawn("git", ["cat-file", "--batch"], {
    cwd: gitRoot,
    env: environment,
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(-1));
    child.once("close", resolve);
  });
  const parseChunk = createBlobBatchParser();
  const createdDirectories = new Set<string>();
  let written = 0;

  child.stdin.on("error", () => undefined);
  child.stdin.end(`${entries.map(({ objectId }) => objectId).join("\n")}\n`);

  try {
    for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      for (const blob of parseChunk(chunk)) {
        const entry = entries[written];

        if (!entry) {
          throw stagedContentError("The staged files could not be exported.");
        }

        const filePath = path.resolve(rootDir, entry.path);

        if (!isWithin(rootDir, filePath)) {
          throw stagedContentError("The Git index contains an unsafe path.");
        }

        const directory = path.dirname(filePath);

        if (!createdDirectories.has(directory)) {
          await mkdir(directory, { recursive: true });
          createdDirectories.add(directory);
        }

        await writeFile(filePath, blob, { flag: "wx" });
        written += 1;
      }
    }
  } finally {
    child.kill();
  }

  const exitCode = await exited;

  if (written !== entries.length || (exitCode !== 0 && exitCode !== null)) {
    throw stagedContentError("The staged files could not be exported.");
  }
};

/**
 * Exports the Git index (the content `git commit` would record) into a
 * private temporary directory so a scan gates staged content instead of the
 * working tree. Only regular files are written; nothing from the repository
 * is executed.
 */
const exportStagedTree = async (
  projectPath: string,
  {
    cwd = process.cwd(),
    environment = process.env,
  }: ExportStagedTreeOptions = {}
): Promise<StagedTree> => {
  const gitEnvironment = createGitEnvironment(environment, cwd);
  const resolvedProjectPath = await realpath(path.resolve(cwd, projectPath));
  // With GIT_DIR exported (as Git does for hooks), Git derives the worktree
  // from the working directory, so resolve it from where the hook runs.
  const topLevel = (
    await runGit(
      ["rev-parse", "--show-toplevel"],
      gitEnvironment.GIT_DIR ? cwd : resolvedProjectPath,
      gitEnvironment
    )
  )
    .toString("utf8")
    .trim();
  const gitRoot = await realpath(topLevel);

  if (!isWithin(gitRoot, resolvedProjectPath)) {
    throw stagedContentError(
      "--staged requires a project inside a Git worktree with a readable index."
    );
  }

  const entries = parseIndexEntries(
    await runGit(["ls-files", "--stage", "-z"], gitRoot, gitEnvironment)
  );
  const temporaryDirectory = await realpath(
    await mkdtemp(path.join(tmpdir(), "shadscan-staged-"))
  );
  const removeSync = (): void => {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    removeSync();
    process.kill(process.pid, signal);
  };
  let removed = false;
  const cleanup = async (): Promise<void> => {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);

    if (removed) {
      return;
    }

    removed = true;
    await rm(temporaryDirectory, { force: true, recursive: true });
  };

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  // Keep the repository's directory name and mark the export root as a Git
  // worktree boundary, so discovery stops where it would in the real checkout.
  const rootDir = path.join(temporaryDirectory, path.basename(gitRoot));

  try {
    await mkdir(path.join(rootDir, ".git"), { recursive: true });
    await writeStagedBlobs({
      entries,
      environment: gitEnvironment,
      gitRoot,
      rootDir,
    });
  } catch (error) {
    await cleanup();
    throw error instanceof ProjectDiscoveryError
      ? error
      : stagedContentError("The staged files could not be exported.");
  }

  return {
    cleanup,
    projectPath: path.join(
      rootDir,
      path.relative(gitRoot, resolvedProjectPath)
    ),
    rootDir,
  };
};

export type { ExportStagedTreeOptions, StagedTree };
export { exportStagedTree };
