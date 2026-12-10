import { getJsxAttributeValue } from "../ast";
import { compareCodeUnits } from "../deterministic-order";
import { getUiSdkNamedControls } from "./control-names";
import { isNamedText, readAttributeText } from "./jsx-text";
import { getSpreadBoundary, isHiddenFromAgents } from "./name-sources";
import type { UiSdkIndex, UiSdkPartInstance } from "./project-index/types";
import { getRowCallback, isWithin } from "./rows";

const ACCORDION = "@ui-sdk/react/accordion";
const ALERT_DIALOG = "@ui-sdk/react/alert-dialog";
const AVATAR = "@ui-sdk/react/avatar";
const DIALOG = "@ui-sdk/react/dialog";
const MENU = "@ui-sdk/react/menu";
const TOOLTIP = "@ui-sdk/react/tooltip";
const NAME_KEYS = ["aria-label", "aria-labelledby", "role"];
/** Props that connect a trigger to a root it doesn't sit in. */
const DETACHED_PROPS = ["controller", "handle"];

/** A root and the parts it pairs with, per overlay. */
const OVERLAYS = [
  {
    content: "DialogContent",
    entry: DIALOG,
    root: "Dialog",
    trigger: "DialogTrigger",
  },
  {
    content: "AlertDialogContent",
    entry: ALERT_DIALOG,
    root: "AlertDialog",
    trigger: "AlertDialogTrigger",
  },
] as const;

/**
 * One AR5 problem. `fail` is definite; `advisory` is a heuristic or a
 * boundary the index can't see through.
 */
interface OverlayProblem {
  readonly instance: UiSdkPartInstance;
  readonly kind: "advisory" | "fail";
  readonly message: string;
  readonly remediation: string;
}

const tag = (instance: UiSdkPartInstance): string =>
  `\`<${instance.tagName}>\``;

const is = (
  instance: { entry: string | null; part: string },
  entry: string,
  part: string
): boolean => instance.entry === entry && instance.part === part;

const hasAriaName = (instance: UiSdkPartInstance): boolean =>
  isNamedText(readAttributeText(instance.ast.opening, "aria-label")) ||
  isNamedText(readAttributeText(instance.ast.opening, "aria-labelledby"));

const getDetachedKey = (instance: UiSdkPartInstance): string | null => {
  const attribute = instance.attributes.find((candidate) =>
    DETACHED_PROPS.includes(candidate.name)
  );
  const text = attribute?.ast.attribute.initializer?.getText();

  return text ? `${instance.file}#${attribute?.name}=${text}` : null;
};

const belongsTo = (part: UiSdkPartInstance, root: UiSdkPartInstance): boolean =>
  part.ancestors.find((ancestor) => is(ancestor, root.entry ?? "", root.part))
    ?.id === root.id;

/**
 * How many triggers open a root: those inside it, and detached ones that
 * share its `controller` or `handle`. One in a `.map` the root isn't in
 * counts as several.
 */
const countTriggers = (
  index: UiSdkIndex,
  root: UiSdkPartInstance,
  triggerPart: string
): number => {
  const rootKey = getDetachedKey(root);

  return index.partInstances
    .filter(
      (part) =>
        is(part, root.entry ?? "", triggerPart) &&
        (belongsTo(part, root) ||
          (rootKey !== null && getDetachedKey(part) === rootKey))
    )
    .reduce((total, trigger) => {
      const rows = getRowCallback(trigger.ast.element);
      const repeated = rows !== null && !isWithin(root.ast.element, rows);
      return total + (repeated ? 2 : 1);
    }, 0);
};

const isKeptMounted = (instance: UiSdkPartInstance): boolean => {
  const value = getJsxAttributeValue(instance.ast.opening, "keepMounted");
  return (
    value.kind === "dynamic" ||
    (value.kind === "static" && value.value !== false)
  );
};

/** (a) A dialog with several triggers needs `keepMounted` on its content. */
const checkDialogs = (index: UiSdkIndex): OverlayProblem[] =>
  OVERLAYS.flatMap((overlay) =>
    index.partInstances
      .filter((root) => is(root, overlay.entry, overlay.root))
      .flatMap((root): OverlayProblem[] => {
        const triggers = countTriggers(index, root, overlay.trigger);

        if (triggers < 2) {
          return [];
        }

        const content = index.partInstances.find(
          (part) =>
            is(part, overlay.entry, overlay.content) && belongsTo(part, root)
        );

        if (!content) {
          return [
            {
              instance: root,
              kind: "advisory",
              message: `${tag(root)} has several triggers, but its \`${overlay.content}\` is rendered elsewhere, so \`keepMounted\` can't be checked.`,
              remediation: `Check that \`<${overlay.content}>\` has \`keepMounted\`, so its title names the dialog while it's closed.`,
            },
          ];
        }

        return isKeptMounted(content) || isKeptMounted(root)
          ? []
          : [
              {
                instance: content,
                kind: "fail",
                message: `${tag(root)} has several triggers and ${tag(content)} has no \`keepMounted\`, so the dialog has no name while it's closed.`,
                remediation: `Put \`keepMounted\` on ${tag(content)}, so its title names the dialog while it's closed.`,
              },
            ];
      })
  );

/** (b) Each row needs its own Menu, with a trigger named for the row. */
const checkMenus = (index: UiSdkIndex): OverlayProblem[] => {
  const names = new Map(
    getUiSdkNamedControls(index).map((control) => [
      control.instance,
      control.name,
    ])
  );

  return index.partInstances
    .filter((trigger) => is(trigger, MENU, "MenuTrigger"))
    .flatMap((trigger): OverlayProblem[] => {
      const rows = getRowCallback(trigger.ast.element);

      if (!rows || isHiddenFromAgents(trigger)) {
        return [];
      }

      const menuRef = trigger.ancestors.find((ancestor) =>
        is(ancestor, MENU, "Menu")
      );
      const menu = index.partInstances.find((part) => part.id === menuRef?.id);

      if (!(menu && isWithin(menu.ast.element, rows))) {
        return [
          {
            instance: trigger,
            kind: "advisory",
            message: `${tag(trigger)} renders once per row, but its Menu doesn't: a Menu can't take a name of its own, so a shared one can't tell rows apart.`,
            remediation:
              'Give each row its own `<Menu>`, with a trigger named for its row, like `aria-label="Actions for Jane Doe"`.',
          },
        ];
      }

      const name = names.get(trigger);
      const isStatic = name?.kind === "named" && name.text.kind === "static";

      return isStatic
        ? [
            {
              instance: trigger,
              kind: "fail",
              message: `${tag(trigger)} "${name.text.kind === "static" ? name.text.value : ""}" is named the same in every row, so agents can't tell the rows' menus apart.`,
              remediation: `Name each row's ${tag(trigger)} for its row, like \`aria-label="Actions for Jane Doe"\`.`,
            },
          ]
        : [];
    });
};

/**
 * A root that needs `aria-label` of its own: a spread that may set it is an
 * advisory.
 */
const requireAriaName = (
  index: UiSdkIndex,
  instance: UiSdkPartInstance,
  problem: { message: string; remediation: string }
): OverlayProblem[] => {
  if (hasAriaName(instance) || isHiddenFromAgents(instance)) {
    return [];
  }

  const boundary = getSpreadBoundary(instance, NAME_KEYS, index.boundaries);

  return [
    boundary
      ? {
          instance,
          kind: "advisory",
          message: boundary,
          remediation: problem.remediation,
        }
      : { instance, kind: "fail", ...problem },
  ];
};

/** (c) A Tooltip shared by several triggers needs its own `aria-label`. */
const checkTooltips = (index: UiSdkIndex): OverlayProblem[] =>
  index.partInstances
    .filter(
      (root) =>
        is(root, TOOLTIP, "Tooltip") &&
        countTriggers(index, root, "TooltipTrigger") >= 2
    )
    .flatMap((root) =>
      requireAriaName(index, root, {
        message: `${tag(root)} is shared by several triggers and has no \`aria-label\`, so agents see it without a name.`,
        remediation: `Give the shared ${tag(root)} its own \`aria-label\`.`,
      })
    );

/** (d) An Avatar needs `role="img"` and `aria-label`, or `aria-hidden`. */
const checkAvatars = (index: UiSdkIndex): OverlayProblem[] =>
  index.partInstances
    .filter((avatar) => is(avatar, AVATAR, "Avatar"))
    .flatMap((avatar) => {
      const role = getJsxAttributeValue(avatar.ast.opening, "role");
      const isImage =
        role.kind === "dynamic" ||
        (role.kind === "static" && role.value === "img");
      const problem = {
        message: `${tag(avatar)} has no \`role="img"\` with an \`aria-label\`, so agents see an unnamed component.`,
        remediation: `Give ${tag(avatar)} \`role="img"\` and an \`aria-label\` with the person's name, or \`aria-hidden="true"\` when it's decorative.`,
      };

      if (isHiddenFromAgents(avatar) || (isImage && hasAriaName(avatar))) {
        return [];
      }

      const boundary = getSpreadBoundary(avatar, NAME_KEYS, index.boundaries);

      return [
        boundary
          ? {
              instance: avatar,
              kind: "advisory" as const,
              message: boundary,
              remediation: problem.remediation,
            }
          : { instance: avatar, kind: "fail" as const, ...problem },
      ];
    });

/** (e) An Accordion with several written sections needs `aria-label`. */
const checkAccordions = (index: UiSdkIndex): OverlayProblem[] =>
  index.partInstances
    .filter((root) => is(root, ACCORDION, "Accordion"))
    .filter((root) => {
      const items = index.partInstances.filter(
        (item) =>
          is(item, ACCORDION, "AccordionItem") &&
          belongsTo(item, root) &&
          getRowCallback(item.ast.element) === getRowCallback(root.ast.element)
      );
      return items.length >= 2;
    })
    .flatMap((root) =>
      requireAriaName(index, root, {
        message: `${tag(root)} has several sections and no \`aria-label\`, so agents see it without a name.`,
        remediation: `Give ${tag(root)} an \`aria-label\` that says what its sections hold.`,
      })
    );

const SUBJECTS: readonly (readonly [string, string])[] = [
  [ACCORDION, "Accordion"],
  [ALERT_DIALOG, "AlertDialog"],
  [AVATAR, "Avatar"],
  [DIALOG, "Dialog"],
  [MENU, "Menu"],
  [TOOLTIP, "Tooltip"],
];

/** How many dialogs, menus, tooltips, avatars and accordions are rendered. */
const countOverlaySubjects = (index: UiSdkIndex): number =>
  index.partInstances.filter((instance) =>
    SUBJECTS.some(([entry, part]) => is(instance, entry, part))
  ).length;

/** Every AR5 problem, sorted by location. */
const findOverlayProblems = (index: UiSdkIndex): OverlayProblem[] =>
  [
    ...checkDialogs(index),
    ...checkMenus(index),
    ...checkTooltips(index),
    ...checkAvatars(index),
    ...checkAccordions(index),
  ].sort(
    (left, right) =>
      compareCodeUnits(left.instance.file, right.instance.file) ||
      left.instance.line - right.instance.line ||
      left.instance.column - right.instance.column
  );

export type { OverlayProblem };
export { countOverlaySubjects, findOverlayProblems };
