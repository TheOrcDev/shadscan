import type { AuditEvidence, AuditRule, AuditRuleResult } from "../audit";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import {
  getUiSdkNamedControls,
  type UiSdkNamedControl,
} from "../ui-sdk/control-names";
import { getUiSdkIndex } from "../ui-sdk/index";
import { notApplicable, pass } from "./rule-result";

const MAX_EVIDENCE = 10;

const toEvidence = (
  control: UiSdkNamedControl,
  message: string
): AuditEvidence[] => [
  {
    filePath: control.instance.file,
    line: control.instance.line,
    message,
  },
  ...(control.definition
    ? [
        {
          filePath: control.definition.file,
          line: control.definition.line,
          message: `The root slot of the primitive behind \`<${control.instance.tagName}>\` is defined here.`,
        },
      ]
    : []),
];

/** Up to `MAX_EVIDENCE` controls, then one line counting the rest. */
const collectEvidence = (
  controls: readonly UiSdkNamedControl[],
  describe: (control: UiSdkNamedControl) => string
): AuditEvidence[] => {
  const shown = controls
    .slice(0, MAX_EVIDENCE)
    .flatMap((control) => toEvidence(control, describe(control)));
  const hidden = controls.length - MAX_EVIDENCE;
  const next = controls[MAX_EVIDENCE]?.instance;

  return hidden > 0 && next
    ? [
        ...shown,
        {
          filePath: next.file,
          line: next.line,
          message: `${hidden} more UI SDK control${hidden === 1 ? "" : "s"} like these, from here on.`,
        },
      ]
    : shown;
};

const getMessage = (control: UiSdkNamedControl): string =>
  control.name.kind === "named" ? "" : control.name.message;

const getResult = (controls: readonly UiSdkNamedControl[]): AuditRuleResult => {
  const unnamed = controls.filter((control) => control.name.kind === "unnamed");
  const [first] = unnamed;

  if (first?.name.kind === "unnamed") {
    return {
      evidence: collectEvidence(unnamed, getMessage),
      remediation: first.name.remediation,
      status: "fail",
    };
  }

  const uncertain = controls.filter(
    (control) => control.name.kind === "boundary"
  );

  if (uncertain.length > 0) {
    return {
      confidence: "low",
      evidence: collectEvidence(uncertain, getMessage),
      remediation:
        "Check that each listed control gets a name where the index can't see it, such as a wrapper's props.",
      status: "advisory",
    };
  }

  return pass(
    controls.length === 1
      ? "The one rendered UI SDK control that needs a name has one."
      : `All ${controls.length} rendered UI SDK controls have a name.`
  );
};

const uiSdkControlsNamedRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Checks that every rendered UI SDK control has the accessible name agents find it by: a FieldLabel, the component's label part, visible text, or aria-label where text doesn't apply.",
  id: "ui-sdk-controls-named",
  maxScore: 5,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);
    const controls = getUiSdkNamedControls(index);

    if (controls.length === 0) {
      return notApplicable("No UI SDK controls that need a name are rendered.");
    }

    return getResult(controls);
  },
  severity: "error",
  title: "UI SDK controls are named",
};

export { uiSdkControlsNamedRule };
