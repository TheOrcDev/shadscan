import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { classifyScanInputPath } from "@shadscan/cli";
import { pack } from "tar-stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractTarGzip,
  extractTarGzipStream,
} from "../../lib/shadscan-api/archive";
import { classifyGitHubProjectPath } from "../../lib/shadscan-api/github-tree";

interface TestArchiveEntry {
  contents?: Buffer | string;
  header: Parameters<ReturnType<typeof pack>["entry"]>[0];
}

interface TestArchive {
  gzip: Buffer;
  tar: Buffer;
}

const cleanupPaths: string[] = [];

const collectTarStream = async (
  archive: ReturnType<typeof pack>
): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of archive) {
    if (!(chunk instanceof Uint8Array)) {
      throw new Error("tar-stream emitted a non-binary chunk.");
    }
    const buffer = Buffer.from(chunk);
    chunks.push(buffer);
    totalBytes += buffer.byteLength;
  }

  return Buffer.concat(chunks, totalBytes);
};

const createTarGzip = async (
  entries: TestArchiveEntry[]
): Promise<TestArchive> => {
  const archive = pack();
  const tarPromise = collectTarStream(archive);

  for (const entry of entries) {
    const contents = Buffer.from(entry.contents ?? "");
    await new Promise<void>((resolve, reject) => {
      archive.entry(
        { ...entry.header, size: contents.byteLength },
        contents,
        (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        }
      );
    });
  }

  archive.finalize();
  const tar = await tarPromise;
  return { gzip: gzipSync(tar), tar };
};

const createDestination = async (): Promise<string> => {
  const destination = await mkdtemp(
    path.join(tmpdir(), "shadscan-archive-test-")
  );
  cleanupPaths.push(destination);
  return destination;
};

const createChunkedStream = (
  buffer: Buffer,
  chunkSize: number
): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < buffer.byteLength; offset += chunkSize) {
        controller.enqueue(
          Uint8Array.from(buffer.subarray(offset, offset + chunkSize))
        );
      }
      controller.close();
    },
  });

const expectArchiveError = async (
  promise: Promise<void>,
  code: string,
  status = 422
): Promise<void> => {
  await expect(promise).rejects.toMatchObject({ code, status });
};

afterEach(async () => {
  for (const cleanupPath of cleanupPaths.splice(0)) {
    await rm(cleanupPath, { force: true, recursive: true });
  }
});

describe("hosted scan archive extraction", () => {
  it("extracts regular files and directories with private file modes", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      { header: { name: "app/", type: "directory" } },
      {
        contents: "export default function Page() {}\n",
        header: { name: "app/page.tsx", type: "file" },
      },
      {
        contents: '{"name":"fixture"}\n',
        header: { name: "package.json", type: "file" },
      },
    ]);

    await extractTarGzip(gzip, destination, {
      forbiddenPathBehavior: "reject",
    });

    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export default function Page() {}\n"
    );
    expect(await readFile(path.join(destination, "package.json"), "utf8")).toBe(
      '{"name":"fixture"}\n'
    );
    const fileMode = (await stat(path.join(destination, "app/page.tsx"))).mode;
    expect(fileMode.toString(8).slice(-3)).toBe("600");
  });

  it.each([
    "../outside.ts",
    "app/../../outside.ts",
    "app\\page.tsx",
    "/absolute.ts",
    "C:/absolute.ts",
  ])("rejects an unsafe archive path: %s", async (name) => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      { contents: "unsafe", header: { name, type: "file" } },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, {
        forbiddenPathBehavior: "reject",
      }),
      "UNSAFE_ARCHIVE_PATH"
    );
  });

  it.each([
    { linkname: "target.ts", type: "symlink" as const },
    { linkname: "target.ts", type: "link" as const },
    { type: "fifo" as const },
  ])("rejects links and special entries: $type", async (specialEntry) => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        header: {
          ...specialEntry,
          name: "app/unsupported",
        },
      },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, {
        forbiddenPathBehavior: "reject",
      }),
      "UNSUPPORTED_ARCHIVE_ENTRY"
    );
  });

  it("rejects duplicate normalized paths", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        contents: '{"name":"first"}',
        header: { name: "package.json", type: "file" },
      },
      {
        contents: '{"name":"second"}',
        header: { name: "package.json", type: "file" },
      },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, {
        forbiddenPathBehavior: "reject",
      }),
      "ARCHIVE_DUPLICATE_PATH"
    );
  });

  it.each([
    {
      entries: [
        {
          contents: "ancestor",
          header: { name: "app", type: "file" as const },
        },
        {
          contents: "descendant",
          header: { name: "app/page.tsx", type: "file" as const },
        },
      ],
      order: "ancestor file first",
    },
    {
      entries: [
        {
          contents: "descendant",
          header: { name: "app/page.tsx", type: "file" as const },
        },
        {
          contents: "ancestor",
          header: { name: "app", type: "file" as const },
        },
      ],
      order: "descendant file first",
    },
  ])(
    "rejects conflicting archive paths with the $order",
    async ({ entries }) => {
      const destination = await createDestination();
      const { gzip } = await createTarGzip(entries);

      await expectArchiveError(
        extractTarGzip(gzip, destination, {
          forbiddenPathBehavior: "reject",
        }),
        "ARCHIVE_PATH_CONFLICT"
      );
    }
  );

  it("accepts explicit directory metadata after its descendants", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        contents: "export default function Page() {}\n",
        header: { name: "app/page.tsx", type: "file" },
      },
      { header: { name: "app/", type: "directory" } },
    ]);

    await extractTarGzip(gzip, destination, {
      forbiddenPathBehavior: "reject",
    });

    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export default function Page() {}\n"
    );
  });

  it("rejects a file whose declared contents exceed the per-entry limit", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        contents: "12345",
        header: { name: "app/page.tsx", type: "file" },
      },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, {
        forbiddenPathBehavior: "reject",
        limits: { maxFileBytes: 4 },
      }),
      "ARCHIVE_FILE_TOO_LARGE"
    );
  });

  it("skips an oversized asset when the scanner does not read it", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        contents: "image-bytes",
        header: { name: "public/demo.png", type: "file" },
      },
      {
        contents: "export{}",
        header: { name: "app/page.tsx", type: "file" },
      },
    ]);

    await extractTarGzip(gzip, destination, {
      entryPolicy: classifyScanInputPath,
      forbiddenPathBehavior: "skip",
      limits: { maxFileBytes: 8 },
    });

    await expect(
      stat(path.join(destination, "public/demo.png"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export{}"
    );
  });

  it("does not count irrelevant entries against the retained-entry budget", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      ...Array.from({ length: 5 }, (_, index) => ({
        contents: `doc ${index}`,
        header: {
          name: `docs/generated-${index}.md`,
          type: "file" as const,
        },
      })),
      {
        contents: "export default function Page() {}\n",
        header: { name: "app/page.tsx", type: "file" },
      },
    ]);

    await extractTarGzip(gzip, destination, {
      entryPolicy: classifyScanInputPath,
      forbiddenPathBehavior: "skip",
      limits: { maxEntries: 1 },
    });

    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export default function Page() {}\n"
    );
  });

  it("enforces compressed and expanded memory limits at the byte boundary", async () => {
    const { gzip, tar } = await createTarGzip([
      {
        contents: "boundary",
        header: { name: "package.json", type: "file" },
      },
    ]);
    const exactDestination = await createDestination();
    const compressedOverflowDestination = await createDestination();
    const expandedOverflowDestination = await createDestination();

    await extractTarGzip(gzip, exactDestination, {
      forbiddenPathBehavior: "reject",
      limits: {
        maxCompressedBytes: gzip.byteLength,
        maxExpandedBytes: tar.byteLength,
      },
    });
    expect(
      await readFile(path.join(exactDestination, "package.json"), "utf8")
    ).toBe("boundary");

    await expect(
      extractTarGzip(gzip, compressedOverflowDestination, {
        forbiddenPathBehavior: "reject",
        limits: { maxCompressedBytes: gzip.byteLength - 1 },
      })
    ).rejects.toMatchObject({
      code: "ARCHIVE_COMPRESSED_TOO_LARGE",
      sourceLimit: {
        kind: "compressed_bytes",
        limit: gzip.byteLength - 1,
        observed: gzip.byteLength,
        unit: "bytes",
      },
      status: 413,
    });
    await expect(
      extractTarGzip(gzip, expandedOverflowDestination, {
        forbiddenPathBehavior: "reject",
        limits: { maxExpandedBytes: tar.byteLength - 1 },
      })
    ).rejects.toMatchObject({
      code: "ARCHIVE_EXPANDED_TOO_LARGE",
      sourceLimit: {
        kind: "expanded_bytes",
        limit: tar.byteLength - 1,
        observed: tar.byteLength,
        unit: "bytes",
      },
    });
  });

  it("streams, hashes, and filters a GitHub archive across chunk boundaries", async () => {
    const destination = await createDestination();
    const { gzip, tar } = await createTarGzip([
      {
        contents: "image-bytes-that-are-not-retained",
        header: { name: "repository/public/demo.png", type: "file" },
      },
      {
        contents: "export{}",
        header: { name: "repository/app/page.tsx", type: "file" },
      },
    ]);

    const result = await extractTarGzipStream(
      createChunkedStream(gzip, 7),
      destination,
      {
        entryPolicy: classifyScanInputPath,
        forbiddenPathBehavior: "skip",
        limits: { maxFileBytes: 8 },
        stripComponents: 1,
      }
    );

    expect(result).toEqual({
      compressedBytes: gzip.byteLength,
      expandedBytes: tar.byteLength,
      sourceDigest: `sha256:${createHash("sha256").update(gzip).digest("hex")}`,
    });
    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export{}"
    );
    await expect(
      stat(path.join(destination, "public/demo.png"))
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports the measured chunk when a streamed compressed limit is crossed", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      {
        contents: "export{}",
        header: { name: "repository/app/page.tsx", type: "file" },
      },
    ]);
    const limit = gzip.byteLength - 1;

    await expect(
      extractTarGzipStream(createChunkedStream(gzip, limit), destination, {
        forbiddenPathBehavior: "skip",
        limits: { maxCompressedBytes: limit },
        stripComponents: 1,
      })
    ).rejects.toMatchObject({
      code: "ARCHIVE_COMPRESSED_TOO_LARGE",
      sourceLimit: {
        kind: "compressed_bytes",
        limit,
        observed: gzip.byteLength,
        unit: "bytes",
      },
    });
  });

  it("stops a streamed compression bomb at the expanded-byte limit", async () => {
    const destination = await createDestination();
    const { gzip, tar } = await createTarGzip([
      {
        contents: "x".repeat(4096),
        header: { name: "repository/app/page.tsx", type: "file" },
      },
    ]);
    const limit = tar.byteLength - 1;

    await expect(
      extractTarGzipStream(createChunkedStream(gzip, 13), destination, {
        forbiddenPathBehavior: "skip",
        limits: { maxExpandedBytes: limit },
        stripComponents: 1,
      })
    ).rejects.toMatchObject({
      code: "ARCHIVE_EXPANDED_TOO_LARGE",
      sourceLimit: {
        kind: "expanded_bytes",
        limit,
        unit: "bytes",
      },
    });
  });

  it("classifies malformed streamed gzip input", async () => {
    const destination = await createDestination();

    await expect(
      extractTarGzipStream(
        createChunkedStream(Buffer.from("not-gzip"), 2),
        destination,
        { forbiddenPathBehavior: "skip" }
      )
    ).rejects.toMatchObject({ code: "MALFORMED_ARCHIVE" });
  });

  it("cancels the web response stream when extraction is aborted", async () => {
    const destination = await createDestination();
    const controller = new AbortController();
    const abortReason = new Error("stream stopped");
    const pendingPull = Promise.withResolvers<void>();
    const pullStarted = Promise.withResolvers<void>();
    let cancelled = false;
    let sentHeader = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
      pull(streamController) {
        if (!sentHeader) {
          sentHeader = true;
          streamController.enqueue(Uint8Array.from([0x1f, 0x8b]));
          return;
        }
        pullStarted.resolve();
        return pendingPull.promise;
      },
    });

    const extraction = extractTarGzipStream(stream, destination, {
      forbiddenPathBehavior: "skip",
      signal: controller.signal,
    });
    await pullStarted.promise;
    controller.abort(abortReason);
    pendingPull.resolve();

    await expect(extraction).rejects.toBe(abortReason);
    expect(cancelled).toBe(true);
  });

  it("classifies a truncated tar payload as a malformed archive", async () => {
    const destination = await createDestination();
    const { tar } = await createTarGzip([
      {
        contents: "x".repeat(1024),
        header: { name: "app/page.tsx", type: "file" },
      },
    ]);
    const truncatedArchive = gzipSync(tar.subarray(0, 768));

    await expectArchiveError(
      extractTarGzip(truncatedArchive, destination, {
        forbiddenPathBehavior: "reject",
      }),
      "MALFORMED_ARCHIVE"
    );
  });

  it.each([
    ".env",
    ".env.production",
    ".git/config",
    "app/node_modules/package/index.js",
    "dist/bundle.js",
    "keys/server.pem",
  ])("rejects a forbidden snapshot path: %s", async (name) => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      { contents: "secret", header: { name, type: "file" } },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, {
        forbiddenPathBehavior: "reject",
      }),
      "FORBIDDEN_SNAPSHOT_PATH"
    );
  });

  it("strips the GitHub archive root and skips forbidden repository paths", async () => {
    const destination = await createDestination();
    const archiveRoot = "owner-repository-0123456";
    const { gzip } = await createTarGzip([
      { header: { name: `${archiveRoot}/`, type: "directory" } },
      {
        contents: '{"name":"fixture"}\n',
        header: { name: `${archiveRoot}/package.json`, type: "file" },
      },
      {
        contents: "export default function Page() {}\n",
        header: { name: `${archiveRoot}/app/page.tsx`, type: "file" },
      },
      {
        contents: "generated",
        header: {
          name: `${archiveRoot}/node_modules/package/index.js`,
          type: "file",
        },
      },
    ]);

    await extractTarGzip(gzip, destination, {
      forbiddenPathBehavior: "skip",
      stripComponents: 1,
    });

    expect(await readFile(path.join(destination, "package.json"), "utf8")).toBe(
      '{"name":"fixture"}\n'
    );
    expect(await readFile(path.join(destination, "app/page.tsx"), "utf8")).toBe(
      "export default function Page() {}\n"
    );
    await expect(
      stat(path.join(destination, "node_modules/package/index.js"))
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      stat(path.join(destination, archiveRoot))
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("drains links outside the retained GitHub project without materializing them", async () => {
    const destination = await createDestination();
    const archiveRoot = "owner-repository-0123456";
    const { gzip } = await createTarGzip([
      {
        contents: "# Agents\n",
        header: { name: `${archiveRoot}/CLAUDE.md`, type: "file" },
      },
      {
        header: {
          linkname: "CLAUDE.md",
          name: `${archiveRoot}/AGENTS.md`,
          type: "symlink",
        },
      },
      {
        header: {
          linkname: "../../../outside.tsx",
          name: `${archiveRoot}/apps/admin/src/App.tsx`,
          type: "symlink",
        },
      },
      {
        header: {
          linkname: `${archiveRoot}/CLAUDE.md`,
          name: `${archiveRoot}/apps/web/README.md`,
          type: "link",
        },
      },
      { header: { name: `${archiveRoot}/apps/web/pipe`, type: "fifo" } },
      {
        contents: '{"name":"web"}\n',
        header: { name: `${archiveRoot}/apps/web/package.json`, type: "file" },
      },
      {
        contents: "export const App = () => null;\n",
        header: { name: `${archiveRoot}/apps/web/src/App.tsx`, type: "file" },
      },
    ]);

    await extractTarGzipStream(createChunkedStream(gzip, 64), destination, {
      entryPolicy: (relativePath) =>
        classifyGitHubProjectPath(relativePath, "apps/web"),
      forbiddenPathBehavior: "skip",
      stripComponents: 1,
    });

    expect(
      await readFile(path.join(destination, "apps/web/src/App.tsx"), "utf8")
    ).toBe("export const App = () => null;\n");
    for (const skippedPath of [
      "AGENTS.md",
      "apps/admin/src/App.tsx",
      "apps/web/README.md",
      "apps/web/pipe",
    ]) {
      await expect(
        lstat(path.join(destination, skippedPath))
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it.each([
    "apps/web/src/link.tsx",
    "apps/web/package.json",
    "apps/web/public/favicon.ico",
  ])(
    "still rejects a link at a retained GitHub project path: %s",
    async (name) => {
      const destination = await createDestination();
      const { gzip } = await createTarGzip([
        {
          header: {
            linkname: "../../outside",
            name: `repository/${name}`,
            type: "symlink",
          },
        },
      ]);

      await expectArchiveError(
        extractTarGzipStream(createChunkedStream(gzip, 64), destination, {
          entryPolicy: (relativePath) =>
            classifyGitHubProjectPath(relativePath, "apps/web"),
          forbiddenPathBehavior: "skip",
          stripComponents: 1,
        }).then(() => undefined),
        "UNSUPPORTED_ARCHIVE_ENTRY"
      );
    }
  );

  it("keeps rejecting every link in policy-free snapshot uploads", async () => {
    const destination = await createDestination();
    const { gzip } = await createTarGzip([
      { contents: "# Agents\n", header: { name: "CLAUDE.md", type: "file" } },
      {
        header: { linkname: "CLAUDE.md", name: "AGENTS.md", type: "symlink" },
      },
    ]);

    await expectArchiveError(
      extractTarGzip(gzip, destination, { forbiddenPathBehavior: "reject" }),
      "UNSUPPORTED_ARCHIVE_ENTRY"
    );
  });
});
