import { defineConfig } from "tsup";

const banner = {
  js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
};
const hostedRuntimeBanner = {
  js: 'import { createRequire as createHostedRuntimeRequire } from "node:module"; import { dirname as getHostedRuntimeDirname } from "node:path"; import { fileURLToPath as hostedRuntimeFileURLToPath } from "node:url"; const __filename = hostedRuntimeFileURLToPath(import.meta.url); const __dirname = getHostedRuntimeDirname(__filename); const require = createHostedRuntimeRequire(import.meta.url);',
};

const configureEsbuild = (options: { sourcesContent?: boolean }): void => {
  options.sourcesContent = false;
};

const configureCliEsbuild = (options: {
  chunkNames?: string;
  sourcesContent?: boolean;
}): void => {
  configureEsbuild(options);
  options.chunkNames = "chunks/[name]-[hash]";
};

// The MCP SDK (and the validator family its server core imports) is a
// devDependency bundled into dist, mirroring commander: users install
// six runtime deps, not an HTTP stack. cli:smoke audits the emitted
// bundle for the SDK's HTTP-transport modules.
const bundledDependencies = [
  "commander",
  /^@modelcontextprotocol\/sdk/,
  "ajv",
  "ajv-formats",
  "json-schema-typed",
  "zod-to-json-schema",
  "eventsource-parser",
  "content-type",
];

export default defineConfig([
  {
    banner,
    // Both dist builds run in parallel, so each cleans only its own files.
    clean: ["!cli.*", "!chunks/**"],
    dts: {
      entry: {
        cli: "src/bin.ts",
        index: "src/index.ts",
      },
    },
    entry: {
      index: "src/index.ts",
    },
    esbuildOptions: configureEsbuild,
    external: ["playwright-core"],
    format: ["esm"],
    noExternal: bundledDependencies,
    platform: "node",
    sourcemap: true,
    // The library entry stays one self-contained file for importers and the
    // hosted scanner's production trace.
    splitting: false,
    target: "node22",
  },
  {
    banner,
    clean: ["!index.*", "!**/*.d.ts"],
    dts: false,
    entry: {
      cli: "src/bin.ts",
    },
    esbuildOptions: configureCliEsbuild,
    external: ["playwright-core"],
    format: ["esm"],
    noExternal: bundledDependencies,
    platform: "node",
    sourcemap: true,
    // Code splitting turns cli.ts's dynamic imports (the scan pipeline, MCP
    // server, and browser check) into dist/chunks/ files loaded on demand.
    // Without it, esbuild inlines them and hoists their external imports —
    // including the TypeScript compiler — to the top of dist/cli.js, so every
    // invocation, even --version, pays to load them.
    splitting: true,
    target: "node22",
  },
  {
    banner: hostedRuntimeBanner,
    clean: true,
    dts: false,
    entry: {
      index: "src/index.ts",
    },
    esbuildOptions: configureEsbuild,
    external: ["playwright-core"],
    format: ["esm"],
    noExternal: [/.*/],
    outDir: "../../.shadscan-runtime",
    platform: "node",
    sourcemap: false,
    splitting: false,
    target: "node22",
  },
]);
