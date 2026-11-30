import {
  isJsxAttribute,
  isJsxElement,
  isJsxFragment,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  type JsxElement,
  type JsxOpeningLikeElement,
  type Node,
} from "typescript";
import {
  collectUiModuleImports,
  resolveUiTagName,
  type UiModuleImports,
} from "../anatomy";
import {
  getJsxAttributeValue,
  getJsxOwnerKey,
  getJsxTagName,
  getLineNumber,
  type ParsedSourceFile,
  parseProjectSourceFiles,
  visitJsxNodes,
  walkNodes,
} from "../ast";
import type { AuditRule, AuditRuleResult } from "../audit";
import { advisory, fail, notApplicable, pass } from "./rule-result";

const FORM_CONTROL_TAGS = new Set([
  "Input",
  "SelectTrigger",
  "Textarea",
  "input",
  "select",
  "textarea",
]);
const GENERATED_UI_PATH_PATTERN = /[/\\]components[/\\]ui[/\\]/;
const WHITESPACE_PATTERN = /\s+/;
const FIELD_CONTAINERS = [
  { container: "Field", error: "FieldError", module: "field" },
  { container: "FormItem", error: "FormMessage", module: "form" },
] as const;

interface ShadcnFieldImports {
  field: UiModuleImports;
  form: UiModuleImports;
}

const collectShadcnFieldImports = (
  file: ParsedSourceFile,
  uiAlias: string | undefined
): ShadcnFieldImports => ({
  field: collectUiModuleImports(file.sourceFile, uiAlias, "field"),
  form: collectUiModuleImports(file.sourceFile, uiAlias, "form"),
});

const resolvesTo = (
  node: JsxOpeningLikeElement,
  imports: UiModuleImports,
  component: string
): boolean => {
  const tagName = getJsxTagName(node);

  return tagName !== null && resolveUiTagName(tagName, imports) === component;
};

/**
 * Enclosing JSX nodes, nearest first, excluding the control itself. A JSX
 * attribute or self-closing element (e.g. a `render` prop) counts as a
 * boundary, so a control rendered from a prop is not mistaken for a direct
 * child of the element around that prop.
 */
const getEnclosingJsxNodes = (
  node: JsxOpeningLikeElement,
  ancestors: Node[]
): Node[] =>
  ancestors
    .filter(
      (ancestor) =>
        (isJsxElement(ancestor) && ancestor.openingElement !== node) ||
        isJsxFragment(ancestor) ||
        isJsxSelfClosingElement(ancestor) ||
        isJsxAttribute(ancestor)
    )
    .reverse();

const containsErrorComponent = (
  container: JsxElement,
  imports: UiModuleImports,
  containerName: string,
  errorName: string
): boolean => {
  let found = false;

  walkNodes(container, (node, ancestors) => {
    if (
      found ||
      !(isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) ||
      !resolvesTo(node, imports, errorName)
    ) {
      return;
    }

    // An error inside a nested Field/FormItem belongs to that field.
    found = !ancestors.some(
      (ancestor) =>
        ancestor !== container &&
        isJsxElement(ancestor) &&
        resolvesTo(ancestor.openingElement, imports, containerName)
    );
  });

  return found;
};

/**
 * shadcn's FormControl is a Slot that injects aria-describedby (pointing at
 * FormDescription/FormMessage) into its direct child at runtime. That only
 * links to error content when the enclosing FormItem renders a FormMessage.
 */
const isFormControlChildWithMessage = (
  node: JsxOpeningLikeElement,
  ancestors: Node[],
  imports: ShadcnFieldImports
): boolean => {
  const enclosing = getEnclosingJsxNodes(node, ancestors);
  const parent = enclosing[0];

  if (
    !(
      parent &&
      isJsxElement(parent) &&
      resolvesTo(parent.openingElement, imports.form, "FormControl")
    )
  ) {
    return false;
  }

  const formItem = enclosing.find(
    (ancestor): ancestor is JsxElement =>
      isJsxElement(ancestor) &&
      resolvesTo(ancestor.openingElement, imports.form, "FormItem")
  );

  return (
    formItem !== undefined &&
    containsErrorComponent(formItem, imports.form, "FormItem", "FormMessage")
  );
};

/**
 * The error component (FieldError / FormMessage) rendered beside the control
 * in its nearest shadcn Field / FormItem, if any.
 */
const getSiblingErrorComponent = (
  node: JsxOpeningLikeElement,
  ancestors: Node[],
  imports: ShadcnFieldImports
): string | null => {
  for (const enclosing of getEnclosingJsxNodes(node, ancestors)) {
    if (!isJsxElement(enclosing)) {
      continue;
    }

    for (const { container, error, module } of FIELD_CONTAINERS) {
      if (resolvesTo(enclosing.openingElement, imports[module], container)) {
        return containsErrorComponent(
          enclosing,
          imports[module],
          container,
          error
        )
          ? error
          : null;
      }
    }
  }

  return null;
};

type ShadcnErrorAssociation =
  | { kind: "form-control" }
  | { errorComponent: string; kind: "sibling-error" };

/**
 * How the stock shadcn primitives around a control without its own
 * aria-describedby/aria-errormessage associate it with an error, if at all.
 */
const getShadcnErrorAssociation = (
  node: JsxOpeningLikeElement,
  ancestors: Node[],
  imports: ShadcnFieldImports
): ShadcnErrorAssociation | null => {
  if (isFormControlChildWithMessage(node, ancestors, imports)) {
    return { kind: "form-control" };
  }

  const errorComponent = getSiblingErrorComponent(node, ancestors, imports);

  return errorComponent ? { errorComponent, kind: "sibling-error" } : null;
};

const hasInvalidState = (node: JsxOpeningLikeElement): boolean => {
  const ariaInvalid = getJsxAttributeValue(node, "aria-invalid");

  return (
    ariaInvalid.kind === "dynamic" ||
    (ariaInvalid.kind === "static" &&
      ariaInvalid.value !== false &&
      ariaInvalid.value !== null &&
      ariaInvalid.value !== undefined &&
      ariaInvalid.value !== "false")
  );
};

/**
 * Evaluates one aria-invalid control: null when it is associated with error
 * content, otherwise an advisory (unverifiable) or a failure.
 */
const evaluateInvalidControl = ({
  ancestors,
  elementIds,
  file,
  node,
  shadcnImports,
  tagName,
}: {
  ancestors: Node[];
  elementIds: Set<string> | undefined;
  file: ParsedSourceFile;
  node: JsxOpeningLikeElement;
  shadcnImports: ShadcnFieldImports;
  tagName: string;
}): AuditRuleResult | null => {
  const descriptionAttributes = [
    getJsxAttributeValue(node, "aria-describedby"),
    getJsxAttributeValue(node, "aria-errormessage"),
  ];
  const staticReferences = descriptionAttributes.flatMap((attribute) =>
    attribute.kind === "static" && typeof attribute.value === "string"
      ? attribute.value.trim().split(WHITESPACE_PATTERN).filter(Boolean)
      : []
  );

  if (
    staticReferences.length > 0 &&
    staticReferences.every((reference) => elementIds?.has(reference) === true)
  ) {
    return null;
  }

  if (descriptionAttributes.some((attribute) => attribute.kind === "dynamic")) {
    return advisory(
      `${tagName} uses a dynamic error-message reference that cannot be verified statically.`,
      "Ensure every rendered ID in aria-describedby or aria-errormessage points to error content.",
      file.filePath,
      getLineNumber(file, node)
    );
  }

  const shadcnAssociation = descriptionAttributes.every(
    (attribute) => attribute.kind === "absent"
  )
    ? getShadcnErrorAssociation(node, ancestors, shadcnImports)
    : null;

  if (shadcnAssociation?.kind === "form-control") {
    return null;
  }

  if (shadcnAssociation) {
    return advisory(
      `${tagName} sets aria-invalid beside a ${shadcnAssociation.errorComponent} that it does not reference.`,
      `Give the ${shadcnAssociation.errorComponent} an id and reference it from aria-describedby or aria-errormessage so assistive technology links the error to the field.`,
      file.filePath,
      getLineNumber(file, node)
    );
  }

  const missingReferences = staticReferences.filter(
    (reference) => elementIds?.has(reference) !== true
  );

  return fail(
    missingReferences.length > 0
      ? `${tagName} references missing error content: ${missingReferences.join(", ")}.`
      : `${tagName} exposes aria-invalid without an associated error message.`,
    "Reference an existing help/error element with aria-describedby or aria-errormessage.",
    { filePath: file.filePath, line: getLineNumber(file, node) }
  );
};

const invalidFieldsAssociatedWithErrorsRule: AuditRule = {
  adapters: ["core"],
  category: "forms",
  confidence: "high",
  description:
    "Checks aria-invalid form controls for an associated error description.",
  id: "invalid-fields-associated-with-errors",
  maxScore: 2,
  run: async ({ project }) => {
    const files = (await parseProjectSourceFiles(project)).filter(
      (file) => !GENERATED_UI_PATH_PATTERN.test(file.filePath)
    );
    let invalidControlCount = 0;
    let failure: AuditRuleResult | null = null;
    let uncertainResult: AuditRuleResult | null = null;
    const uiAlias = project.shadcn.aliases.ui;

    for (const file of files) {
      const elementIdsByOwner = new Map<string, Set<string>>();
      const shadcnImports = collectShadcnFieldImports(file, uiAlias);

      visitJsxNodes([file], ({ ancestors, node }) => {
        if (isJsxElement(node)) {
          return;
        }

        const id = getJsxAttributeValue(node, "id");

        if (
          id.kind === "static" &&
          typeof id.value === "string" &&
          id.value.trim().length > 0
        ) {
          const ownerKey = getJsxOwnerKey(file, ancestors);
          const elementIds = elementIdsByOwner.get(ownerKey) ?? new Set();
          elementIds.add(id.value.trim());
          elementIdsByOwner.set(ownerKey, elementIds);
        }
      });

      visitJsxNodes([file], ({ ancestors, node }) => {
        if (failure || isJsxElement(node)) {
          return;
        }

        const tagName = getJsxTagName(node);

        if (
          !(tagName && FORM_CONTROL_TAGS.has(tagName) && hasInvalidState(node))
        ) {
          return;
        }

        invalidControlCount += 1;
        const result = evaluateInvalidControl({
          ancestors,
          elementIds: elementIdsByOwner.get(getJsxOwnerKey(file, ancestors)),
          file,
          node,
          shadcnImports,
          tagName,
        });

        if (result?.status === "fail") {
          failure = result;
        } else if (result) {
          uncertainResult ??= result;
        }
      });

      if (failure) {
        return failure;
      }
    }

    if (invalidControlCount === 0) {
      return notApplicable("No controls using aria-invalid were found.");
    }

    return (
      uncertainResult ??
      pass(
        `All ${invalidControlCount} aria-invalid controls are associated with error content.`
      )
    );
  },
  severity: "error",
  title: "invalid fields reference their errors",
};

export { invalidFieldsAssociatedWithErrorsRule };
