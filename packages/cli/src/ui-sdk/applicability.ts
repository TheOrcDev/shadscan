import type { ProjectDiscovery } from "../discovery";

/**
 * The one applicability predicate for every UI SDK rule and for the
 * `agent-ready` category (plan decision D6): the project declares
 * `@ui-sdk/react`, directly or through a workspace root that hoists it
 * (discovery's fallback).
 *
 * - **Declared, not imported.** `audit.ts` decides which rules run before any
 *   of them reads source, so the gate can't consult the UI SDK index's
 *   import detection without parsing every project, UI SDK or not. A package
 *   that imports `@ui-sdk/react` without any manifest declaring it can't
 *   install it either, so declaration is the practical signal.
 * - **`@ui-sdk/react`, not `@ui-sdk/core`.** A project that declares only
 *   `@ui-sdk/core` (another framework binding, or no binding yet) has no
 *   React parts for these rules to check.
 */
const isUiSdkProject = (project: ProjectDiscovery): boolean =>
  (project.uiSdk?.reactVersion ?? null) !== null;

/**
 * What a UI SDK rule returns when it is called for a project without UI SDK.
 * `runAudit` never gets there: rules marked `requires: "ui-sdk"` are skipped
 * for such projects, so their reports gain no finding.
 */
const UI_SDK_NOT_APPLICABLE_MESSAGE = "This project doesn't use UI SDK.";

export { isUiSdkProject, UI_SDK_NOT_APPLICABLE_MESSAGE };
