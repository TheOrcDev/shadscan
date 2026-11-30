import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectDiscoveryError } from "../src/discovery";
import { exportStagedTree } from "../src/staged-tree";

const temporaryDirectories: string[] = [];

/** Git configuration and repository variables from the caller are ignored. */
const createGitTestEnvironment = (
  overrides: Record<string, string> = {}
): NodeJS.ProcessEnv => {
  const environment: NodeJS.ProcessEnv = { ...process.env };

  for (const name of Object.keys(environment)) {
    if (name.startsWith("GIT_")) {
      Reflect.deleteProperty(environment, name);
    }
  }

  return {
    ...environment,
    GIT_CONFIG_GLOBAL: path.join(tmpdir(), "shadscan-missing-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    ...overrides,
  };
};

const git = (
  cwd: string,
  args: string[],
  { environment = createGitTestEnvironment(), input = "" } = {}
): string => {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: environment,
    input,
  });

  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }

  return result.stdout;
};

const exists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

const createRepository = async (): Promise<{
  root: string;
  write: (relativePath: string, content: string) => Promise<void>;
}> => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "shadscan-staged-repo-"))
  );
  temporaryDirectories.push(root);
  git(root, ["init", "--quiet"]);

  return {
    root,
    write: async (relativePath, content) => {
      const filePath = path.join(root, relativePath);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, content);
    },
  };
};

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

describe("exportStagedTree", () => {
  it("exports staged content instead of the working tree and cleans up", async () => {
    const repository = await createRepository();
    await repository.write("package.json", '{"name":"staged"}\n');
    await repository.write("src/App.tsx", "export const staged = true;\n");
    git(repository.root, ["add", "--all"]);
    await repository.write("src/App.tsx", "export const unstaged = true;\n");
    await repository.write("src/Untracked.tsx", "export {};\n");

    const tree = await exportStagedTree(repository.root, {
      environment: createGitTestEnvironment(),
    });

    try {
      expect(tree.projectPath).toBe(tree.rootDir);
      expect(path.basename(tree.rootDir)).toBe(path.basename(repository.root));
      expect(
        await readFile(path.join(tree.projectPath, "src/App.tsx"), "utf8")
      ).toBe("export const staged = true;\n");
      expect(
        await exists(path.join(tree.projectPath, "src/Untracked.tsx"))
      ).toBe(false);
      expect(await exists(path.join(tree.rootDir, ".git"))).toBe(true);
    } finally {
      await tree.cleanup();
    }

    expect(await exists(tree.rootDir)).toBe(false);
    await expect(tree.cleanup()).resolves.toBeUndefined();
  });

  it("maps a monorepo project path into the exported repository", async () => {
    const repository = await createRepository();
    await repository.write("package.json", '{"private":true}\n');
    await repository.write("pnpm-workspace.yaml", "packages:\n  - apps/*\n");
    await repository.write("apps/web/package.json", '{"name":"web"}\n');
    await repository.write("packages/ui/button.tsx", "export {};\n");
    git(repository.root, ["add", "--all"]);

    const tree = await exportStagedTree(
      path.join(repository.root, "apps/web"),
      {
        environment: createGitTestEnvironment(),
      }
    );

    try {
      expect(tree.projectPath).toBe(path.join(tree.rootDir, "apps", "web"));
      expect(
        await readFile(path.join(tree.projectPath, "package.json"), "utf8")
      ).toBe('{"name":"web"}\n');
      expect(await exists(path.join(tree.rootDir, "pnpm-workspace.yaml"))).toBe(
        true
      );
      expect(
        await exists(path.join(tree.rootDir, "packages/ui/button.tsx"))
      ).toBe(true);
    } finally {
      await tree.cleanup();
    }
  });

  it("reads the index Git hands to hooks through relative variables", async () => {
    const repository = await createRepository();
    await repository.write("apps/web/package.json", '{"name":"web"}\n');
    git(repository.root, ["add", "--all"]);
    // `git commit <pathspec>` runs hooks against a temporary index whose path
    // is exported relative to the worktree root, alongside GIT_DIR.
    await repository.write("apps/web/package.json", '{"name":"partial"}\n');
    git(repository.root, ["add", "--all"], {
      environment: createGitTestEnvironment({
        GIT_INDEX_FILE: ".git/partial-index",
      }),
    });
    await repository.write("apps/web/package.json", '{"name":"working"}\n');

    const tree = await exportStagedTree("apps/web", {
      cwd: repository.root,
      environment: createGitTestEnvironment({
        GIT_DIR: ".git",
        GIT_INDEX_FILE: ".git/partial-index",
      }),
    });

    try {
      expect(tree.projectPath).toBe(path.join(tree.rootDir, "apps", "web"));
      expect(
        await readFile(path.join(tree.projectPath, "package.json"), "utf8")
      ).toBe('{"name":"partial"}\n');
    } finally {
      await tree.cleanup();
    }
  });

  it("writes raw blobs and skips symbolic links", async () => {
    const repository = await createRepository();
    const binary = Buffer.from([0, 1, 2, 10, 13, 10, 255]);
    await repository.write("package.json", '{"name":"raw"}\n');
    await writeFile(path.join(repository.root, "logo.bin"), binary);
    await symlink("package.json", path.join(repository.root, "linked.json"));
    git(repository.root, ["add", "--all"]);

    const tree = await exportStagedTree(repository.root, {
      environment: createGitTestEnvironment(),
    });

    try {
      expect(await readFile(path.join(tree.rootDir, "logo.bin"))).toEqual(
        binary
      );
      expect(await exists(path.join(tree.rootDir, "linked.json"))).toBe(false);
    } finally {
      await tree.cleanup();
    }
  });

  it("rejects an index with unresolved merge conflicts", async () => {
    const repository = await createRepository();
    await repository.write("package.json", '{"name":"conflict"}\n');
    git(repository.root, ["add", "--all"]);
    const objectId = git(repository.root, [
      "rev-parse",
      ":package.json",
    ]).trim();
    git(repository.root, ["update-index", "--index-info"], {
      input: `0 ${"0".repeat(40)}\tpackage.json\n100644 ${objectId} 2\tpackage.json\n100644 ${objectId} 3\tpackage.json\n`,
    });

    await expect(
      exportStagedTree(repository.root, {
        environment: createGitTestEnvironment(),
      })
    ).rejects.toMatchObject({
      message: "--staged cannot scan an index with unresolved merge conflicts.",
    });
  });

  it("requires a Git worktree", async () => {
    const directory = await realpath(
      await mkdtemp(path.join(tmpdir(), "shadscan-staged-no-git-"))
    );
    temporaryDirectories.push(directory);

    const failure = await exportStagedTree(directory, {
      environment: createGitTestEnvironment({
        GIT_CEILING_DIRECTORIES: path.dirname(directory),
      }),
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ProjectDiscoveryError);
    expect(failure).toMatchObject({
      message:
        "--staged requires a project inside a Git worktree with a readable index.",
    });
  });
});
