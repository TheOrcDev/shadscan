import {
  forEachChild,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  type JsxOpeningLikeElement,
  type Node,
  ScriptKind,
} from "typescript";
import {
  getJsxAttributeValue,
  getJsxTagName,
  getParsedSourceFile,
  getStaticClassNames,
} from "../ast";
import type { AuditRule } from "../audit";
import { fail, pass } from "./rule-result";
import {
  getProjectSourceFiles,
  getProjectStyleFiles,
  type SourceFile,
} from "./source-files";

const FOCUS_REPLACEMENT_PATTERN =
  /focus-visible:(?:ring|outline|border|shadow)|focus:(?:ring|outline|border|shadow)/;
const CSS_RULE_PATTERN = /([^{}]+)\{([^{}]*)\}/g;
const CSS_COMMENT_PATTERN = /\/\*[\s\S]*?\*\//g;
const CSS_IMPORTANT_PATTERN = /\s*!\s*important\s*$/i;
const CSS_OUTLINE_REMOVAL_VALUE_PATTERN = /^(?:none|0)$/;
const CSS_VISIBLE_PROPERTY_PATTERN =
  /^(?:border(?:-color|-style|-width)?|box-shadow|outline)$/i;
const FOCUS_PSEUDO_PATTERN = /:(?:focus-visible|focus-within|focus)\b/;
const ALL_FOCUS_PSEUDOS_PATTERN = /:(?:focus-visible|focus-within|focus)\b/g;
const CLASS_SEPARATOR_PATTERN = /\s+/;
const FOCUSABLE_CUSTOM_TAG_PATTERN =
  /(?:Button|Trigger|Input|Textarea|Select|Checkbox|Radio|Switch|Slider|Item|Link|Tab)(?:Primitive)?$/;
const NATIVE_FOCUSABLE_TAGS = new Set([
  "button",
  "input",
  "select",
  "summary",
  "textarea",
]);

interface CssRule {
  body: string;
  index: number;
  selectors: string[];
}

const parseCssRules = (css: string): CssRule[] =>
  [...css.matchAll(CSS_RULE_PATTERN)].map((match) => ({
    body: match[2] ?? "",
    index: match.index,
    selectors: (match[1] ?? "")
      .split(",")
      .map((selector) => selector.trim())
      .filter(Boolean),
  }));

const getBaseSelector = (selector: string): string =>
  selector.replace(ALL_FOCUS_PSEUDOS_PATTERN, "").replace(/\s+/g, " ").trim();

interface CssDeclaration {
  important: boolean;
  property: string;
  value: string;
}

const parseCssDeclarations = (body: string): CssDeclaration[] =>
  body
    .replace(CSS_COMMENT_PATTERN, "")
    .split(";")
    .flatMap((declaration) => {
      const separatorIndex = declaration.indexOf(":");

      if (separatorIndex < 0) {
        return [];
      }

      const property = declaration
        .slice(0, separatorIndex)
        .trim()
        .toLowerCase();
      const rawValue = declaration
        .slice(separatorIndex + 1)
        .trim()
        .toLowerCase();

      return property
        ? [
            {
              important: CSS_IMPORTANT_PATTERN.test(rawValue),
              property,
              value: rawValue.replace(CSS_IMPORTANT_PATTERN, "").trim(),
            },
          ]
        : [];
    });

/**
 * Resolves each property to the declaration that wins inside one rule body:
 * a later declaration overrides an earlier one unless only the earlier one
 * is `!important`.
 */
const getEffectiveDeclarations = (
  body: string
): Map<string, CssDeclaration> => {
  const effective = new Map<string, CssDeclaration>();

  for (const declaration of parseCssDeclarations(body)) {
    const current = effective.get(declaration.property);

    if (current?.important && !declaration.important) {
      continue;
    }

    effective.set(declaration.property, declaration);
  }

  return effective;
};

const removesOutline = (body: string): boolean => {
  const outline = getEffectiveDeclarations(body).get("outline");

  return (
    outline !== undefined &&
    CSS_OUTLINE_REMOVAL_VALUE_PATTERN.test(outline.value)
  );
};

const hasVisibleFocusStyle = (body: string): boolean =>
  [...getEffectiveDeclarations(body).values()].some(
    ({ property, value }) =>
      CSS_VISIBLE_PROPERTY_PATTERN.test(property) &&
      value !== "" &&
      value !== "0" &&
      value !== "none"
  );

const hasMatchingFocusReplacement = (
  removalSelector: string,
  rules: CssRule[]
): boolean => {
  const baseSelector = getBaseSelector(removalSelector);

  return rules.some(
    (rule) =>
      hasVisibleFocusStyle(rule.body) &&
      rule.selectors.some(
        (selector) =>
          FOCUS_PSEUDO_PATTERN.test(selector) &&
          getBaseSelector(selector) === baseSelector
      )
  );
};

// Union of every class that may apply on some render: an outline-none or a
// focus replacement in a conditional branch or an unrecognized call counts.
const getStaticClassValue = (node: JsxOpeningLikeElement): string => {
  const { always, conditional, possible } = getStaticClassNames(node);
  return [...always, ...conditional, ...possible].join(" ");
};

const suppressesOwnOutline = (classValue: string): boolean =>
  classValue.split(CLASS_SEPARATOR_PATTERN).some((className) => {
    if (className === "outline-none") {
      return true;
    }

    return !className.includes("[") && className.endsWith(":outline-none");
  });

const isPotentialFocusTarget = (node: JsxOpeningLikeElement): boolean => {
  const tagName = getJsxTagName(node);

  if (!tagName) {
    return false;
  }

  if (NATIVE_FOCUSABLE_TAGS.has(tagName)) {
    return true;
  }

  if (tagName === "a" && getJsxAttributeValue(node, "href").kind !== "absent") {
    return true;
  }

  if (FOCUSABLE_CUSTOM_TAG_PATTERN.test(tagName)) {
    return true;
  }

  const tabIndex = getJsxAttributeValue(node, "tabIndex");
  if (
    tabIndex.kind === "static" &&
    typeof tabIndex.value === "number" &&
    tabIndex.value >= 0
  ) {
    return true;
  }

  const contentEditable = getJsxAttributeValue(node, "contentEditable");
  return contentEditable.kind === "static" && contentEditable.value === true;
};

const findSourceOutlineSuppression = (file: SourceFile): number | null => {
  // Every source file is parsed as TSX; `.tsx` files reuse the shared AST.
  const { sourceFile } = getParsedSourceFile(file, ScriptKind.TSX);
  let suppressionLine: number | null = null;

  const visit = (node: Node): void => {
    if (suppressionLine !== null) {
      return;
    }

    if (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) {
      const classValue = getStaticClassValue(node);

      if (
        isPotentialFocusTarget(node) &&
        suppressesOwnOutline(classValue) &&
        !FOCUS_REPLACEMENT_PATTERN.test(classValue)
      ) {
        suppressionLine =
          sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
            .line + 1;
        return;
      }
    }

    forEachChild(node, visit);
  };

  visit(sourceFile);
  return suppressionLine;
};

const focusVisibleNotSuppressedRule: AuditRule = {
  adapters: ["core"],
  category: "interaction",
  confidence: "medium",
  description:
    "Checks explicit focus-outline removal for a visible replacement style.",
  id: "focus-visible-not-suppressed",
  maxScore: 3,
  run: async ({ project }) => {
    const sourceFiles = await getProjectSourceFiles(project);

    for (const file of sourceFiles) {
      const line = findSourceOutlineSuppression(file);

      if (line !== null) {
        return fail(
          "A focus target removes its outline without a visible replacement.",
          "Add a focus-visible ring, outline, border, or shadow before suppressing the default outline.",
          { filePath: file.path, line }
        );
      }
    }

    const styleFiles = await getProjectStyleFiles(project);

    for (const file of styleFiles) {
      const rules = parseCssRules(file.content);

      for (const rule of rules) {
        if (!removesOutline(rule.body)) {
          continue;
        }

        const selectorsWithoutReplacement = rule.selectors.filter(
          (selector) =>
            !(
              hasVisibleFocusStyle(rule.body) ||
              hasMatchingFocusReplacement(selector, rules)
            )
        );

        if (selectorsWithoutReplacement.length > 0) {
          return fail(
            `CSS removes focus outlines from ${selectorsWithoutReplacement.join(", ")} without a matching visible replacement.`,
            "Provide a visible focus-visible style for the same selector before removing user-agent outlines.",
            {
              filePath: file.path,
              line: file.content.slice(0, rule.index).split("\n").length,
            }
          );
        }
      }
    }

    return pass("No uncorrected focus-outline suppression was found.");
  },
  severity: "error",
  title: "focus indicators are not suppressed",
};

export { focusVisibleNotSuppressedRule };
