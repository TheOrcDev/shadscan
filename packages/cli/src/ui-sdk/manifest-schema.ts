import { z } from "zod";

/**
 * The `agent` key a shipped component's primitive declares, as the "In
 * ui-sdk's Components" table in `docs/agents.md` writes it. `shown` is a
 * function upstream, so the manifest only records that one is present; the
 * `source` keeps the table cell verbatim for readable diffs.
 */
const UiSdkAgentKeySchema = z
  .object({
    actions: z.array(z.string()),
    closed: z.boolean(),
    reveals: z.boolean(),
    secret: z.boolean(),
    shown: z.boolean(),
    source: z.string(),
  })
  .strict();

/**
 * One shipped component, keyed in the manifest by its public entry
 * (`@ui-sdk/react/dialog`).
 *
 * - `parts`: every part the entry exports.
 * - `roots`: parts a Composition tree draws at the top, which need no parent.
 * - `parents`: for each part a Composition tree places under another, the
 *   parts it may sit directly under. A part can be both a root and a child
 *   (`Toggle` alone, or inside `ToggleGroup`). Parts no tree draws have no
 *   entry, so their placement is unknown rather than free.
 * - `dataSlots` and `dataAttributes`: the Data Attributes section, per part.
 */
const UiSdkComponentSchema = z
  .object({
    agentKey: UiSdkAgentKeySchema.optional(),
    dataAttributes: z.record(z.string(), z.array(z.string())),
    dataSlots: z.record(z.string(), z.string()),
    parents: z.record(z.string(), z.array(z.string())),
    parts: z.array(z.string()).min(1),
    roots: z.array(z.string()),
    title: z.string(),
  })
  .strict();

/**
 * The generated UI SDK manifest (`manifest.generated.json`), written by
 * `scripts/generate-ui-sdk-manifest.ts` from the pinned `@ui-sdk/react` and
 * `@ui-sdk/core` devDependencies.
 *
 * - `version`: the `@ui-sdk/react` version the manifest was generated from.
 * - `supportedRange`: the `@ui-sdk/react` versions manifest-driven rules
 *   trust (plan decision D5).
 * - `entries` and `coreEntries`: every public import specifier of each
 *   package.
 */
const UiSdkManifestSchema = z
  .object({
    components: z.record(z.string(), UiSdkComponentSchema),
    coreEntries: z.array(z.string()).min(1),
    entries: z.array(z.string()).min(1),
    supportedRange: z.string().min(1),
    version: z.string().min(1),
  })
  .strict();

type UiSdkAgentKey = z.infer<typeof UiSdkAgentKeySchema>;
type UiSdkComponent = z.infer<typeof UiSdkComponentSchema>;
type UiSdkManifest = z.infer<typeof UiSdkManifestSchema>;

export type { UiSdkAgentKey, UiSdkComponent, UiSdkManifest };
export { UiSdkManifestSchema };
