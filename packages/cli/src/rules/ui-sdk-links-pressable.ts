import type { AuditEvidence, AuditRule } from "../audit";
import { compareCodeUnits } from "../deterministic-order";
import {
  isUiSdkProject,
  UI_SDK_NOT_APPLICABLE_MESSAGE,
} from "../ui-sdk/applicability";
import { getUiSdkIndex, type UiSdkIndex } from "../ui-sdk/index";
import { getLinkPlacement, type LinkPlacement } from "../ui-sdk/link-placement";
import type { UiSdkPlacedElement } from "../ui-sdk/project-index/types";
import { getReactUiSdkFiles, isInReactUiSdkFile } from "../ui-sdk/react-files";
import { notApplicable, pass } from "./rule-result";

const MAX_LISTED = 5;
const REMEDIATION =
  'Render each link agents should follow through a `Button`, like `<Button render={<Link href="/settings" />}>Settings</Button>`.';
const PLACEMENT_TEXT: Readonly<Record<"action" | "navigation", string>> = {
  action: "is a primary call to action",
  navigation: "is in the app's navigation",
};

interface Link {
  readonly element: UiSdkPlacedElement;
  readonly placement: LinkPlacement | null;
  readonly pressable: boolean;
}

/** Native `<a href>` and framework links in React UI SDK files. */
const collectLinks = (index: UiSdkIndex): Link[] => {
  const reactFiles = getReactUiSdkFiles(index);
  const elements = [
    ...index.nativeControls.filter((control) => control.tag === "a"),
    ...index.routerLinks,
  ].filter((element) => isInReactUiSdkFile(element, reactFiles));

  return elements
    .map((element) => ({
      element,
      placement: getLinkPlacement(index, element.ast.opening),
      pressable: element.renderOf !== null,
    }))
    .sort(
      (left, right) =>
        compareCodeUnits(left.element.file, right.element.file) ||
        left.element.line - right.element.line ||
        left.element.column - right.element.column
    );
};

const needsPress = (link: Link): boolean =>
  !link.pressable &&
  (link.placement === "navigation" || link.placement === "action");

const describeRatio = (links: readonly Link[]): string => {
  const pressable = links.filter((link) => link.pressable).length;
  return `${pressable} of ${links.length} link${links.length === 1 ? "" : "s"} in files that render UI SDK components ${pressable === 1 ? "is" : "are"} rendered through a part, so agents can press ${pressable === 1 ? "it" : "them"}.`;
};

const toEvidence = (link: Link): AuditEvidence => ({
  filePath: link.element.file,
  line: link.element.line,
  message: `\`<${link.element.tagName}>\` ${PLACEMENT_TEXT[link.placement as "action" | "navigation"]}, but it isn't a UI SDK part, so agents can't find or press it.`,
});

const uiSdkLinksPressableRule: AuditRule = {
  adapters: ["core"],
  category: "agent-ready",
  confidence: "low",
  description:
    "Reports, for apps with an agent bridge, how many navigation and call-to-action links in UI SDK files are rendered through a part such as Button, which agents can press.",
  id: "ui-sdk-links-pressable",
  maxScore: 1,
  requires: "ui-sdk",
  run: async ({ filesystemRoot, project }) => {
    if (!isUiSdkProject(project)) {
      return notApplicable(UI_SDK_NOT_APPLICABLE_MESSAGE);
    }

    const index = await getUiSdkIndex(project, filesystemRoot);

    if (index.bridge.agents.length === 0) {
      return notApplicable(
        "No agent bridge (`createAgent`) is set up, so agents don't press links yet."
      );
    }

    const links = collectLinks(index);

    if (links.length === 0) {
      return notApplicable("No links are rendered in files that use UI SDK.");
    }

    const unpressable = links.filter(needsPress);

    if (unpressable.length === 0) {
      return pass(describeRatio(links));
    }

    return {
      evidence: [
        { message: describeRatio(links) },
        ...unpressable.slice(0, MAX_LISTED).map(toEvidence),
      ],
      remediation: REMEDIATION,
      status: "fail",
    };
  },
  severity: "info",
  title: "UI SDK links are pressable",
};

export { uiSdkLinksPressableRule };
