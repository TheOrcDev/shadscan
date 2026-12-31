import type { AuditEvidence, AuditRule, AuditRuleResult } from "../audit";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkIndex } from "../ui-sdk/index";
import {
  findLabelCollisions,
  type LabelCollision,
  type NamedCandidate,
} from "../ui-sdk/label-collisions";
import { notApplicable, pass } from "./rule-result";

const MAX_EVIDENCE = 10;

const describe = (candidate: NamedCandidate): string =>
  `\`<${candidate.control.instance.tagName}>\` "${candidate.name}"`;

const describeWithLine = (
  candidate: NamedCandidate,
  other: NamedCandidate
): string =>
  candidate.control.instance.file === other.control.instance.file
    ? `${describe(candidate)} (line ${candidate.control.instance.line})`
    : `${describe(candidate)} (\`${candidate.control.instance.file}\`:${candidate.control.instance.line})`;

const getMessage = ({ first, kind, second }: LabelCollision): string => {
  if (first === second) {
    return `${describe(first)} renders once per row with the same name; rows are likely told apart by their row text.`;
  }

  const pair = `${describe(first)} and ${describeWithLine(second, first)}`;

  if (kind === "rows") {
    return `${pair} collide, but one renders once per row and may be told apart by its row text.`;
  }

  if (kind === "sections") {
    return `${pair} collide, but sit in different labelled sections ("${first.context}" and "${second.context}").`;
  }

  return `${pair} collide: a step naming the shorter one matches both, since a label matches every label that holds its words.`;
};

const toEvidence = (collisions: readonly LabelCollision[]): AuditEvidence[] =>
  collisions.slice(0, MAX_EVIDENCE).map((collision) => ({
    filePath: collision.first.control.instance.file,
    line: collision.first.control.instance.line,
    message: getMessage(collision),
  }));

/** The shorter name of the first pair, and the longer one that holds it. */
const getRemediation = ({ first, second }: LabelCollision): string => {
  const [shorter, longer] =
    first.words.size <= second.words.size ? [first, second] : [second, first];

  return `Give ${describe(shorter)} a word that ${describe(longer)} doesn't have, so a step naming it matches only one control.`;
};

const getResult = (
  collisions: readonly LabelCollision[],
  compared: number
): AuditRuleResult => {
  const fails = collisions.filter((collision) => collision.kind === "same");
  const [first] = fails;

  if (first) {
    return {
      evidence: toEvidence(fails),
      remediation: getRemediation(first),
      status: "fail",
    };
  }

  if (collisions.length > 0) {
    return {
      confidence: "low",
      evidence: toEvidence(collisions),
      remediation:
        "Check that a step can tell these controls apart; if not, give each a name of its own, like a verb plus the row's title.",
      status: "advisory",
    };
  }

  return pass(
    compared === 1
      ? "Only one UI SDK control has a static name, so no names collide."
      : `The ${compared} static UI SDK control names rendered together don't collide.`
  );
};

const uiSdkLabelsUnambiguousRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Checks that UI SDK controls rendered together don't share names: a label matches every label that holds its words, so 'Tip' and 'Custom tip' collide.",
  id: "ui-sdk-labels-unambiguous",
  maxScore: 3,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);
    const { collisions, compared } = findLabelCollisions(index);

    if (compared === 0) {
      return notApplicable(
        "No UI SDK controls with static names are rendered."
      );
    }

    return getResult(collisions, compared);
  },
  severity: "warning",
  title: "UI SDK labels are unambiguous",
};

export { uiSdkLabelsUnambiguousRule };
