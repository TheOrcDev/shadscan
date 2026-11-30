import {
  type Expression,
  isAsExpression,
  isConditionalExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isJsxSelfClosingElement,
  isNoSubstitutionTemplateLiteral,
  isParenthesizedExpression,
  isSatisfiesExpression,
  isStringLiteral,
  type JsxOpeningLikeElement,
  SyntaxKind,
} from "typescript";
import {
  ancestorHasTagName,
  type EvidenceState,
  getJsxAttributeValue,
  getJsxTagName,
  getLineNumber,
  hasJsxAttribute,
  parseProjectSourceFiles,
  visitJsxNodes,
} from "../ast";
import type { AuditRule, AuditRuleResult } from "../audit";
import { advisory, fail, notApplicable, pass } from "./rule-result";

const BUTTON_TAGS = new Set(["Button", "button"]);
const BUTTON_TYPES = new Set(["button", "reset", "submit"]);
const GENERATED_UI_PATH_PATTERN = /[/\\]components[/\\]ui[/\\]/;
const NON_STRING_LITERAL_KINDS = new Set([
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.NumericLiteral,
  SyntaxKind.TrueKeyword,
]);

const unwrapExpression = (expression: Expression): Expression => {
  let current = expression;

  while (
    isParenthesizedExpression(current) ||
    isAsExpression(current) ||
    isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }

  return current;
};

const getTypeExpressionState = (expression: Expression): EvidenceState => {
  const current = unwrapExpression(expression);

  if (isConditionalExpression(current)) {
    const branchStates = [
      getTypeExpressionState(current.whenTrue),
      getTypeExpressionState(current.whenFalse),
    ];

    if (branchStates.includes("invalid")) {
      return "invalid";
    }

    return branchStates.includes("unknown") ? "unknown" : "valid";
  }

  if (isStringLiteral(current) || isNoSubstitutionTemplateLiteral(current)) {
    return BUTTON_TYPES.has(current.text) ? "valid" : "invalid";
  }

  if (
    NON_STRING_LITERAL_KINDS.has(current.kind) ||
    (isIdentifier(current) && current.text === "undefined")
  ) {
    return "invalid";
  }

  return "unknown";
};

const getButtonTypeState = (
  openingElement: JsxOpeningLikeElement
): EvidenceState => {
  const type = getJsxAttributeValue(openingElement, "type");

  if (type.kind === "static") {
    return typeof type.value === "string" && BUTTON_TYPES.has(type.value)
      ? "valid"
      : "invalid";
  }

  if (type.kind === "absent") {
    return "invalid";
  }

  for (const property of openingElement.attributes.properties) {
    if (
      isJsxAttribute(property) &&
      property.name.getText() === "type" &&
      property.initializer &&
      isJsxExpression(property.initializer) &&
      property.initializer.expression
    ) {
      return getTypeExpressionState(property.initializer.expression);
    }
  }

  return "unknown";
};

const formButtonsHaveExplicitTypeRule: AuditRule = {
  adapters: ["core"],
  category: "forms",
  confidence: "high",
  description: "Checks buttons inside forms for an explicit valid type.",
  id: "form-buttons-have-explicit-type",
  maxScore: 2,
  run: async ({ project }) => {
    const files = (await parseProjectSourceFiles(project)).filter(
      (file) => !GENERATED_UI_PATH_PATTERN.test(file.filePath)
    );
    let formButtonCount = 0;
    let failure: AuditRuleResult | null = null;
    let uncertainResult: AuditRuleResult | null = null;

    visitJsxNodes(files, ({ ancestors, file, node }) => {
      if (failure || !(isJsxElement(node) || isJsxSelfClosingElement(node))) {
        return;
      }

      const openingElement = isJsxElement(node) ? node.openingElement : node;
      const tagName = getJsxTagName(openingElement);

      if (
        !(
          tagName &&
          BUTTON_TAGS.has(tagName) &&
          ancestorHasTagName(ancestors, "form")
        ) ||
        hasJsxAttribute(openingElement, "asChild")
      ) {
        return;
      }

      formButtonCount += 1;
      const typeState = getButtonTypeState(openingElement);

      if (typeState === "valid") {
        return;
      }

      if (typeState === "unknown") {
        uncertainResult ??= advisory(
          `${tagName} inside a form uses a dynamic type that cannot be verified statically.`,
          'Ensure the expression always resolves to "submit", "button", or "reset".',
          file.filePath,
          getLineNumber(file, openingElement)
        );
        return;
      }

      failure = fail(
        `${tagName} inside a form has no explicit valid type.`,
        'Set type="submit", type="button", or type="reset" to make its behavior intentional.',
        {
          filePath: file.filePath,
          line: getLineNumber(file, openingElement),
        }
      );
    });

    if (failure) {
      return failure;
    }

    if (formButtonCount === 0) {
      return notApplicable("No buttons inside app-level forms were found.");
    }

    if (uncertainResult) {
      return uncertainResult;
    }

    return pass(`All ${formButtonCount} form buttons declare their type.`);
  },
  severity: "warning",
  title: "form buttons have explicit types",
};

export { formButtonsHaveExplicitTypeRule };
