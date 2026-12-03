import {
  isJsxElement,
  isJsxFragment,
  isJsxSelfClosingElement,
} from "typescript";
import {
  findOwnedSourceScopes,
  getRangeWalkRoot,
  type SourceScope,
  WALK_STOP,
  walkNodes,
} from "../ast";
import type { AuditRule } from "../audit";
import { analyzeFormHookFlow, getSourceScopeKey } from "./form-hook-flow";
import { advisory, fail, notApplicable, pass } from "./rule-result";

const CUSTOM_VALIDATION_PATTERN =
  /\b(?:formState\.errors|fieldState\.error|errors\.\w+|useActionState)/;
const RENDERED_ERROR_PATTERN =
  /<(?:FieldError|FormMessage|ErrorMessage)(?:\s|>)|role\s*=\s*["']alert["']|(?:formState\.errors|fieldState\.error|errors\.\w+)\s*(?:&&|\?)/;

// `errors.push(...)` and an HTML string also match the generic pattern.
// Count that evidence only when its own function renders JSX. Hook-flow
// scopes are concatenated below and stay exempt from this filter.
const scopeRendersJsx = (scope: SourceScope): boolean => {
  let found = false;
  const root = getRangeWalkRoot(scope.file.sourceFile, scope.start, scope.end);

  walkNodes(root, (node) => {
    const start = node.getStart(scope.file.sourceFile);

    if (start < scope.start || node.getEnd() > scope.end) {
      return;
    }

    if (
      isJsxElement(node) ||
      isJsxSelfClosingElement(node) ||
      isJsxFragment(node)
    ) {
      found = true;
      return WALK_STOP;
    }
  });

  return found;
};

const fieldErrorsRenderedRule: AuditRule = {
  adapters: ["core"],
  category: "forms",
  confidence: "medium",
  description:
    "Checks custom form-validation state for rendered field errors. Generic errors.* data counts only inside a function that contains JSX.",
  id: "field-errors-rendered",
  maxScore: 3,
  run: async ({ filesystemRoot, project }) => {
    const hookFlow = await analyzeFormHookFlow(project, filesystemRoot);
    const directValidationScopes = (
      await findOwnedSourceScopes(project, CUSTOM_VALIDATION_PATTERN)
    )
      .filter(scopeRendersJsx)
      .concat(hookFlow.directUseFormScopes)
      .filter(
        (scope) => !hookFlow.providerScopeKeys.has(getSourceScopeKey(scope))
      );
    const validationScopesByKey = new Map(
      directValidationScopes.map((scope) => [getSourceScopeKey(scope), scope])
    );
    const uncertainScopesByKey = new Map<
      string,
      (typeof directValidationScopes)[number]
    >();

    for (const flows of hookFlow.flowsByConsumerKey.values()) {
      for (const flow of flows) {
        const key = getSourceScopeKey(flow.consumer);

        if (flow.kind === "resolved") {
          validationScopesByKey.set(key, flow.consumer);
          uncertainScopesByKey.delete(key);
        } else if (!validationScopesByKey.has(key)) {
          uncertainScopesByKey.set(key, flow.consumer);
        }
      }
    }

    const validationScopes = [...validationScopesByKey.values()];

    if (validationScopes.length === 0 && uncertainScopesByKey.size === 0) {
      return notApplicable("No custom form-validation state was found.");
    }

    for (const scope of validationScopes) {
      if (RENDERED_ERROR_PATTERN.test(scope.content)) {
        continue;
      }

      return fail(
        "Custom validation state exists, but its form surface renders no field-error UI.",
        "Render field errors with FieldError/FormMessage, an explicit error branch, or another visible error component.",
        {
          filePath: scope.file.filePath,
          line: scope.line,
        }
      );
    }

    for (const scope of uncertainScopesByKey.values()) {
      if (RENDERED_ERROR_PATTERN.test(scope.content)) {
        continue;
      }

      return advisory(
        "A form uses a custom hook whose field-error state could not be traced.",
        "Keep the returned useForm instance in a statically traceable custom-hook chain, or verify that this form renders field errors.",
        scope.file.filePath,
        scope.line
      );
    }

    const firstScope =
      validationScopes[0] ?? uncertainScopesByKey.values().next().value;
    return pass(
      "Custom validation errors are rendered in their form UI.",
      firstScope?.file.filePath,
      firstScope?.line
    );
  },
  severity: "error",
  title: "field validation errors are rendered",
};

export { fieldErrorsRenderedRule };
