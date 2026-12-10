import type { AuditEvidence, AuditRule, AuditRuleResult } from "../audit";
import { compareCodeUnits } from "../deterministic-order";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import {
  getUiSdkIndex,
  type UiSdkIndex,
  type UiSdkNativeControl,
  type UiSdkPartInstance,
} from "../ui-sdk/index";
import { isRenderElement } from "../ui-sdk/name-sources";
import { notApplicable, pass } from "./rule-result";

const MAX_LISTED = 5;
const HIDDEN_MARK = "data-agent-hidden";
const FIELD = "@ui-sdk/react/field";
/** Parts a `FieldControl` may sit in, where it's the part's own control. */
const FIELD_CONTROL_HOSTS = new Set([
  "@ui-sdk/react/input#Input",
  "@ui-sdk/react/textarea#Textarea",
]);
const REMEDIATION =
  "Use `Button` from `@ui-sdk/react/button` (or `Input`, `Textarea` or `Select` inside a `Field`).";
/** The part to use instead of `<input type="…">`. */
const INPUT_PARTS: Readonly<Record<string, string>> = {
  checkbox: "Checkbox",
  file: "FileInput",
  number: "NumberInput",
  password: "PasswordInput",
  radio: "RadioGroup",
  range: "Slider",
};

/** A control agents can't see: a native element or a `FieldControl`. */
interface InvisibleControl {
  readonly column: number;
  readonly file: string;
  readonly hidden: boolean;
  readonly line: number;
  readonly message: string;
}

const getStaticType = (control: UiSdkNativeControl): string | null => {
  const type = control.attributes.find(
    (attribute) => attribute.name === "type"
  );

  return type?.value.kind === "static" && typeof type.value.value === "string"
    ? type.value.value
    : null;
};

const getReplacement = (control: UiSdkNativeControl): string => {
  switch (control.tag) {
    case "button":
      return "Button";
    case "select":
      return "Select";
    case "textarea":
      return "Textarea";
    default:
      return INPUT_PARTS[getStaticType(control) ?? ""] ?? "Input";
  }
};

const isHidden = (element: {
  ancestorMarks: readonly string[];
  attributes: readonly { name: string }[];
}): boolean =>
  element.ancestorMarks.includes(HIDDEN_MARK) ||
  element.attributes.some((attribute) => attribute.name === HIDDEN_MARK);

const fromNative = (control: UiSdkNativeControl): InvisibleControl => {
  const verb = control.tag === "button" ? "press" : "fill";

  return {
    column: control.column,
    file: control.file,
    hidden: isHidden(control),
    line: control.line,
    message: `\`<${control.tagName}>\` isn't a UI SDK part, so agents can't see or ${verb} it: use \`${getReplacement(control)}\`.`,
  };
};

const fromFieldControl = (instance: UiSdkPartInstance): InvisibleControl => ({
  column: instance.column,
  file: instance.file,
  hidden: isHidden(instance),
  line: instance.line,
  message: `\`<${instance.tagName}>\` is a field's bare control, which agents can't see or fill: use \`Input\`, \`Textarea\` or \`Select\` inside the \`Field\`.`,
});

const isBareFieldControl = (instance: UiSdkPartInstance): boolean =>
  instance.entry === FIELD &&
  instance.part === "FieldControl" &&
  !isRenderElement(instance) &&
  !instance.ancestors.some((ancestor) =>
    FIELD_CONTROL_HOSTS.has(`${ancestor.entry}#${ancestor.part}`)
  );

const isInvisibleNative = (control: UiSdkNativeControl): boolean =>
  control.tag !== "a" &&
  control.renderOf === null &&
  !(control.tag === "input" && getStaticType(control) === "hidden");

const REACT_PACKAGE = "@ui-sdk/react";

/**
 * Files that use `@ui-sdk/react` itself, so a file that imports only another
 * binding (`@ui-sdk/solid`, `@ui-sdk/vue`) isn't checked as a React one.
 */
const getReactFiles = (index: UiSdkIndex): Set<string> =>
  new Set(
    index.imports
      .filter((entry) => entry.packageName === REACT_PACKAGE)
      .map((entry) => entry.file)
  );

const collectInvisibleControls = (index: UiSdkIndex): InvisibleControl[] => {
  const reactFiles = getReactFiles(index);
  const natives = index.nativeControls.filter(
    (control) =>
      isInvisibleNative(control) &&
      (control.origin === "rendered" || reactFiles.has(control.file))
  );

  return [
    ...natives.map(fromNative),
    ...index.partInstances.filter(isBareFieldControl).map(fromFieldControl),
  ].sort(
    (left, right) =>
      compareCodeUnits(left.file, right.file) ||
      left.line - right.line ||
      left.column - right.column
  );
};

const toEvidence = (
  controls: readonly InvisibleControl[],
  summary: string
): AuditEvidence[] => [
  { message: summary },
  ...controls.slice(0, MAX_LISTED).map((control) => ({
    filePath: control.file,
    line: control.line,
    message: control.message,
  })),
];

const describeCount = (count: number): string => {
  const listed =
    count > MAX_LISTED ? `; the first ${MAX_LISTED} are listed` : "";
  return `${count} control${count === 1 ? "" : "s"} in files that render UI SDK components ${count === 1 ? "isn't a UI SDK part" : "aren't UI SDK parts"}, so agents can't use ${count === 1 ? "it" : "them"}${listed}.`;
};

const getResult = (controls: readonly InvisibleControl[]): AuditRuleResult => {
  const visible = controls.filter((control) => !control.hidden);

  if (visible.length > 0) {
    return {
      evidence: toEvidence(visible, describeCount(visible.length)),
      remediation: REMEDIATION,
      status: "fail",
    };
  }

  return {
    confidence: "low",
    evidence: toEvidence(
      controls,
      `${controls.length} native control${controls.length === 1 ? " sits" : "s sit"} inside \`${HIDDEN_MARK}\`, so ${controls.length === 1 ? "it's" : "they're"} hidden from agents on purpose.`
    ),
    remediation:
      "Check that agents shouldn't use these controls; if they should, use UI SDK parts and drop `data-agent-hidden`.",
    status: "advisory",
  };
};

const uiSdkControlsArePartsRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Checks that files rendering UI SDK components use UI SDK parts, not native button, input, textarea or select elements or a bare FieldControl, which agents can't see.",
  id: "ui-sdk-controls-are-parts",
  maxScore: 4,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);

    if (index.partInstances.length === 0) {
      return notApplicable("No UI SDK components are rendered.");
    }

    const controls = collectInvisibleControls(index);

    return controls.length > 0
      ? getResult(controls)
      : pass(
          "Files that render UI SDK components use UI SDK parts for every button and form control."
        );
  },
  severity: "warning",
  title: "UI SDK controls are parts",
};

export { uiSdkControlsArePartsRule };
