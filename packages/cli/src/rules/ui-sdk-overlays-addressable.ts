import type { AuditEvidence, AuditRule } from "../audit";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkIndex } from "../ui-sdk/index";
import {
  countOverlaySubjects,
  findOverlayProblems,
  type OverlayProblem,
} from "../ui-sdk/overlay-checks";
import { notApplicable, pass } from "./rule-result";

const MAX_EVIDENCE = 10;

const toEvidence = (problems: readonly OverlayProblem[]): AuditEvidence[] =>
  problems.slice(0, MAX_EVIDENCE).map((problem) => ({
    filePath: problem.instance.file,
    line: problem.instance.line,
    message: problem.message,
  }));

const uiSdkOverlaysAddressableRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Checks that UI SDK dialogs, menus, shared tooltips, avatars and accordions can be found by name: keepMounted for multi-trigger dialogs, a menu per row, and aria-label where the component can't name itself.",
  id: "ui-sdk-overlays-addressable",
  maxScore: 2,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);
    const subjects = countOverlaySubjects(index);

    if (subjects === 0) {
      return notApplicable(
        "No UI SDK dialogs, menus, tooltips, avatars or accordions are rendered."
      );
    }

    const problems = findOverlayProblems(index);
    const fails = problems.filter((problem) => problem.kind === "fail");
    const [firstFail] = fails;

    if (firstFail) {
      return {
        evidence: toEvidence(fails),
        remediation: firstFail.remediation,
        status: "fail",
      };
    }

    const [firstAdvisory] = problems;

    if (firstAdvisory) {
      return {
        confidence: "low",
        evidence: toEvidence(problems),
        remediation: firstAdvisory.remediation,
        status: "advisory",
      };
    }

    return pass(
      subjects === 1
        ? "The one UI SDK dialog, menu, tooltip, avatar or accordion root can be found by name."
        : `All ${subjects} UI SDK dialog, menu, tooltip, avatar and accordion roots can be found by name.`
    );
  },
  severity: "warning",
  title: "UI SDK overlays are addressable",
};

export { uiSdkOverlaysAddressableRule };
