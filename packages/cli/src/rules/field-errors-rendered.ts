import {
  isJsxElement,
  isJsxFragment,
  isJsxSelfClosingElement,
  type Node,
} from "typescript";
import {
  findOwnedSourceScopes,
  isFunctionOwner,
  type SourceScope,
  WALK_STOP,
  walkNodes,
} from "../ast";
import type { AuditRule } from "../audit";
import { analyzeFormHookFlow, getSourceScopeKey } from "./form-hook-flow";
import { advisory, fail, notApplicable, pass } from "./rule-result";

const CUSTOM_VALIDATION_PATTERN =
  /\b(?:formState\.errors|fieldState\.error|errors\.\w+|useActionState)/;
const SPECIFIC_VALIDATION_PATTERN =
  /\b(?:formState\.errors|fieldState\.error|useActionState)/;
const RENDERED_ERROR_PATTERN =
  /<(?:FieldError|FormMessage|ErrorMessage)(?:\s|>)|role\s*=\s*["']alert["']|(?:formState\.errors|fieldState\.error|errors\.\w+)\s*(?:&&|\?)/;

// A match with no function owner becomes the whole file. That range also
// matches a function which is the entire file, so identify the owner by its
// recorded range instead of treating 0..length as module-level.
const scopeOwner = (scope: SourceScope): Node | null => {
  const sourceFile = scope.file.sourceFile;
  let owner: Node | null = null;

  walkNodes(sourceFile, (node) => {
    if (!isFunctionOwner(node)) {
      return;
    }

    if (
      node.getStart(sourceFile) === scope.start &&
      node.getEnd() === scope.end
    ) {
      owner = node;
      return WALK_STOP;
    }
  });

  return owner;
};

const matchLineText = (scope: SourceScope): string => {
  const sourceFile = scope.file.sourceFile;
  const line = Math.max(scope.line - 1, 0);
  const start = sourceFile.getPositionOfLineAndCharacter(line, 0);
  const nextLine = line + 1;
  const end =
    nextLine < sourceFile.getLineStarts().length
      ? sourceFile.getPositionOfLineAndCharacter(nextLine, 0)
      : sourceFile.getEnd();

  return sourceFile.text.slice(start, end);
};

const ownerRendersJsx = (owner: Node): boolean => {
  let found = false;

  walkNodes(owner, (node) => {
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

// Generic `errors.*` counts only inside a function that renders JSX.
// `useActionState`, `formState.errors`, and `fieldState.error` stay eligible
// without JSX. A module-level collection is judged on its match line, so
// another function's JSX cannot qualify it. Hook-flow scopes are concatenated
// below and stay exempt from this filter.
const isValidationEvidence = (scope: SourceScope): boolean => {
  const owner = scopeOwner(scope);

  if (!owner) {
    return SPECIFIC_VALIDATION_PATTERN.test(matchLineText(scope));
  }

  if (SPECIFIC_VALIDATION_PATTERN.test(scope.content)) {
    return true;
  }

  return ownerRendersJsx(owner);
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
      .filter(isValidationEvidence)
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
