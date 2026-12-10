import { parseProjectSourceFiles } from "./ast";
import type {
  AuditCategory,
  AuditReport,
  RunAuditOptions,
  ScanSource,
} from "./audit";
import { auditDiscoveredProject, runAudit } from "./audit";
import type { ProjectDiscovery } from "./discovery";
import { defaultRules } from "./rules/default-rules";

interface ScanOptions {
  category?: AuditCategory;
  filesystemRoot?: string;
  signal?: AbortSignal;
  source?: ScanSource;
}

const BUNDLED_RULESET_VERSION = "2026.12.56";

const toRunAuditOptions = (options: ScanOptions): RunAuditOptions => ({
  category: options.category,
  filesystemRoot: options.filesystemRoot,
  prepareProject: parseProjectSourceFiles,
  rules: defaultRules,
  rulesetVersion: BUNDLED_RULESET_VERSION,
  signal: options.signal,
  source: options.source,
});

const scanProject = async (
  rootDir: string,
  options: ScanOptions = {}
): Promise<AuditReport> => runAudit(rootDir, toRunAuditOptions(options));

/**
 * Scans a project the caller already discovered with the same
 * `filesystemRoot`, such as a workspace package, without discovering it again.
 */
const scanDiscoveredProject = async (
  project: ProjectDiscovery,
  options: ScanOptions = {}
): Promise<AuditReport> =>
  auditDiscoveredProject(project, toRunAuditOptions(options));

export type { ScanOptions };
export { BUNDLED_RULESET_VERSION, scanDiscoveredProject, scanProject };
