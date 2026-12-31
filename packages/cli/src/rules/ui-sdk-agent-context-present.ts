import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { AuditRule, AuditRuleResult } from "../audit";
import type { ProjectDiscovery } from "../discovery";
import { SCAN_SOURCE_LIMITS } from "../source-requirements";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { advisory, fail, notApplicable, pass } from "./rule-result";
import { fileExists, findFiles } from "./source-files";

const LLMS_TXT = "@ui-sdk/react/docs/llms.txt";
const SKILL_NAME = "ui-sdk";
const SKILLS_LOCK = "skills-lock.json";
/**
 * Where coding agents read project instructions. The upstream Quick Start
 * names `AGENTS.md`; the rest hold the same note for agents that don't read
 * it.
 */
const CONTEXT_FILE_PATTERNS = [
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  ".cursor/rules/**/*.{md,mdc}",
  ".github/copilot-instructions.md",
];
const CONTEXT_FILE_DEPTH = 4;
/** Where `npx skills add … --skill ui-sdk` installs the skill. */
const SKILL_PATHS = [
  `.agents/skills/${SKILL_NAME}/SKILL.md`,
  `.claude/skills/${SKILL_NAME}/SKILL.md`,
];
const UI_SDK_MENTION_PATTERN = /@ui-sdk\/|\bui[- ]sdk\b/i;
const AGENTS_NOTE = `Before using ui-sdk, follow the ui-sdk skill if it's installed, and read node_modules/${LLMS_TXT}.`;
const SKILL_COMMAND = `npx skills@latest add vercel-labs/ui --skill ${SKILL_NAME}`;
const REMEDIATION = `Add this note to \`AGENTS.md\`: "${AGENTS_NOTE}" If your coding agent supports skills, also run \`${SKILL_COMMAND}\`.`;

interface ContextFile {
  readonly content: string;
  readonly path: string;
}

interface Mention {
  readonly file: ContextFile;
  readonly line: number;
}

/** The package root first, then the workspace root when it differs. */
const getRoots = (project: ProjectDiscovery): string[] => [
  ...new Set(
    [project.rootDir, project.packageManagerRoot].map((root) =>
      path.resolve(root)
    )
  ),
];

/** `AGENTS.md`, or "the workspace root's `AGENTS.md`" outside the package. */
const describeFile = (project: ProjectDiscovery, filePath: string): string => {
  const fromPackage = path.relative(path.resolve(project.rootDir), filePath);

  if (!fromPackage.startsWith("..")) {
    return `\`${fromPackage.split(path.sep).join("/")}\``;
  }

  const fromRoot = path.relative(
    path.resolve(project.packageManagerRoot),
    filePath
  );

  return `the workspace root's \`${fromRoot.split(path.sep).join("/")}\``;
};

const CONTEXT_FILE_RANKS = new Map([
  ["AGENTS.md", 0],
  ["CLAUDE.md", 1],
]);

const getContextFileRank = (filePath: string): number =>
  CONTEXT_FILE_RANKS.get(path.basename(filePath)) ?? CONTEXT_FILE_RANKS.size;

const readSmallText = async (filePath: string): Promise<string | null> => {
  try {
    if ((await stat(filePath)).size > SCAN_SOURCE_LIMITS.maxFileBytes) {
      return null;
    }

    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
};

const readContextFiles = async (
  project: ProjectDiscovery
): Promise<ContextFile[]> => {
  const files: ContextFile[] = [];

  for (const root of getRoots(project)) {
    const paths = await findFiles(
      root,
      CONTEXT_FILE_PATTERNS,
      CONTEXT_FILE_DEPTH
    );
    // `findFiles` sorts by path, which puts dot directories first; read
    // `AGENTS.md`, then `CLAUDE.md`, then the rest.
    const ordered = paths
      .map((filePath) => ({ filePath, rank: getContextFileRank(filePath) }))
      .sort((left, right) => left.rank - right.rank)
      .map(({ filePath }) => filePath);

    for (const filePath of ordered) {
      const content = await readSmallText(filePath);

      if (content !== null) {
        files.push({ content, path: filePath });
      }
    }
  }

  return files;
};

const findMention = (
  files: readonly ContextFile[],
  matches: (line: string) => boolean
): Mention | null => {
  for (const file of files) {
    const index = file.content.split("\n").findIndex(matches);

    if (index >= 0) {
      return { file, line: index + 1 };
    }
  }

  return null;
};

/** Whether a parsed `skills-lock.json` value records the `ui-sdk` skill. */
const locksSkill = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.some(locksSkill);
  }

  if (!value || typeof value !== "object") {
    return false;
  }

  return Object.entries(value).some(
    ([key, item]) =>
      key === SKILL_NAME ||
      (["name", "skill"].includes(key) && item === SKILL_NAME) ||
      locksSkill(item)
  );
};

const readSkillsLock = async (filePath: string): Promise<boolean> => {
  const text = await readSmallText(filePath);

  if (text === null) {
    return false;
  }

  try {
    return locksSkill(JSON.parse(text));
  } catch {
    return false;
  }
};

/** The installed skill file, or the lockfile that records it. */
const findInstalledSkill = async (
  project: ProjectDiscovery
): Promise<string | null> => {
  for (const root of getRoots(project)) {
    for (const skillPath of SKILL_PATHS) {
      const candidate = path.join(root, skillPath);

      if (await fileExists(candidate)) {
        return candidate;
      }
    }

    const lockPath = path.join(root, SKILLS_LOCK);

    if ((await fileExists(lockPath)) && (await readSkillsLock(lockPath))) {
      return lockPath;
    }
  }

  return null;
};

const getMissingResult = (
  project: ProjectDiscovery,
  files: readonly ContextFile[]
): AuditRuleResult => {
  const [first] = files;

  if (!first) {
    return fail(
      "No `AGENTS.md` or `CLAUDE.md` points coding agents at the UI SDK docs, and the `ui-sdk` skill isn't installed.",
      REMEDIATION
    );
  }

  return fail(
    `${describeFile(project, first.path)} doesn't point coding agents at \`node_modules/${LLMS_TXT}\`, and the \`ui-sdk\` skill isn't installed.`,
    REMEDIATION,
    { filePath: first.path, line: 1 }
  );
};

const uiSdkAgentContextPresentRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Checks that AGENTS.md (or CLAUDE.md) points coding agents at the version-matched UI SDK docs, or that the ui-sdk skill is installed.",
  id: "ui-sdk-agent-context-present",
  maxScore: 2,
  requires: "ui-sdk",
  run: async ({ project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const files = await readContextFiles(project);
    const docsMention = findMention(files, (line) => line.includes(LLMS_TXT));

    if (docsMention) {
      return pass(
        `${describeFile(project, docsMention.file.path)} points coding agents at \`${LLMS_TXT}\`.`,
        docsMention.file.path,
        docsMention.line
      );
    }

    const skill = await findInstalledSkill(project);

    if (skill) {
      return pass(
        `The \`ui-sdk\` skill is installed (${describeFile(project, skill)}).`,
        skill
      );
    }

    const mention = findMention(files, (line) =>
      UI_SDK_MENTION_PATTERN.test(line)
    );

    if (mention) {
      return advisory(
        `${describeFile(project, mention.file.path)} mentions UI SDK but doesn't point at \`node_modules/${LLMS_TXT}\`, the docs that match the installed version.`,
        REMEDIATION,
        mention.file.path,
        mention.line
      );
    }

    return getMissingResult(project, files);
  },
  severity: "warning",
  title: "UI SDK agent context present",
};

export { uiSdkAgentContextPresentRule };
