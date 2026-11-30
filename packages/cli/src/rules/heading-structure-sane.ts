import {
  isArrowFunction,
  isConditionalExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isIfStatement,
  isJsxElement,
  isMethodDeclaration,
  isReturnStatement,
  type Node,
} from "typescript";
import {
  getJsxTagName,
  getLineNumber,
  type ParsedSourceFile,
  parseProjectSourceFiles,
  visitJsxNodes,
} from "../ast";
import type { AuditRule } from "../audit";
import { fail, notApplicable, pass } from "./rule-result";

interface HeadingOccurrence {
  /** Conditional branch taken at each enclosing branch point, keyed by its position. */
  branches: Map<number, string>;
  filePath: string;
  level: number;
  line: number;
  position: number;
  scopeKey: string;
}

const COMPOSED_CONTENT_PATTERN =
  /(?:^|\.)(?:mdx(?:content)?|markdown(?:content)?)$/i;
const HEADING_PATTERN = /^h([1-6])$/;

const isFunctionOwner = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionDeclaration(node) ||
  isFunctionExpression(node) ||
  isMethodDeclaration(node);

const getBranchSide = (ancestor: Node, child: Node): string | null => {
  if (isConditionalExpression(ancestor)) {
    if (child === ancestor.whenTrue) {
      return "true";
    }

    return child === ancestor.whenFalse ? "false" : null;
  }

  if (isIfStatement(ancestor)) {
    if (child === ancestor.thenStatement) {
      return "then";
    }

    return child === ancestor.elseStatement ? "else" : null;
  }

  return null;
};

/**
 * Records which side of every enclosing conditional the node renders in, so
 * headings in mutually exclusive branches of one return are not compared.
 */
const getRenderBranches = (
  file: ParsedSourceFile,
  ancestors: Node[],
  node: Node
): Map<number, string> => {
  const branches = new Map<number, string>();
  const ownerIndex = ancestors.findLastIndex((ancestor) =>
    isFunctionOwner(ancestor)
  );

  for (let index = ownerIndex + 1; index < ancestors.length; index += 1) {
    const ancestor = ancestors[index];
    const child = ancestors[index + 1] ?? node;
    const side = ancestor ? getBranchSide(ancestor, child) : null;

    if (ancestor && side) {
      branches.set(ancestor.getStart(file.sourceFile), side);
    }
  }

  return branches;
};

const areMutuallyExclusive = (
  first: HeadingOccurrence,
  second: HeadingOccurrence
): boolean => {
  for (const [position, side] of first.branches) {
    const otherSide = second.branches.get(position);

    if (otherSide && otherSide !== side) {
      return true;
    }
  }

  return false;
};

const getRenderScopeKey = (
  file: ParsedSourceFile,
  ancestors: Node[]
): string => {
  const owner = ancestors.findLast((ancestor) => isFunctionOwner(ancestor));
  const ownerPosition = owner?.getStart(file.sourceFile) ?? 0;
  const returnStatement = ancestors.findLast(
    (ancestor) =>
      isReturnStatement(ancestor) &&
      (!owner || ancestor.getStart(file.sourceFile) >= ownerPosition)
  );
  const returnPosition = returnStatement?.getStart(file.sourceFile) ?? -1;

  return `${file.filePath}:${ownerPosition}:${returnPosition}`;
};

const headingStructureSaneRule: AuditRule = {
  adapters: ["core"],
  category: "accessibility",
  confidence: "low",
  description:
    "Looks for obvious heading-level skips and multiple primary headings in individual render branches.",
  id: "heading-structure-sane",
  maxScore: 0,
  run: async ({ project }) => {
    const files = await parseProjectSourceFiles(project);
    const compositionBoundariesByScope = new Map<string, number[]>();
    const headingsByScope = new Map<string, HeadingOccurrence[]>();

    visitJsxNodes(files, ({ ancestors, file, node }) => {
      if (isJsxElement(node)) {
        return;
      }

      const tagName = getJsxTagName(node);
      const scopeKey = getRenderScopeKey(file, ancestors);

      if (tagName && COMPOSED_CONTENT_PATTERN.test(tagName)) {
        const boundaries = compositionBoundariesByScope.get(scopeKey) ?? [];
        boundaries.push(node.getStart(file.sourceFile));
        compositionBoundariesByScope.set(scopeKey, boundaries);
      }

      const match = tagName?.match(HEADING_PATTERN);

      if (!match?.[1]) {
        return;
      }

      const headings = headingsByScope.get(scopeKey) ?? [];
      headings.push({
        branches: getRenderBranches(file, ancestors, node),
        filePath: file.filePath,
        level: Number(match[1]),
        line: getLineNumber(file, node),
        position: node.getStart(file.sourceFile),
        scopeKey,
      });
      headingsByScope.set(scopeKey, headings);
    });

    const headings = [...headingsByScope.values()].flat();

    if (headings.length === 0) {
      return notApplicable("No literal heading elements were found.");
    }

    for (const scopeHeadings of headingsByScope.values()) {
      const primaryHeadings = scopeHeadings.filter(
        (heading) => heading.level === 1
      );
      const secondPrimaryHeading = primaryHeadings.find((heading, index) =>
        primaryHeadings
          .slice(0, index)
          .some((earlier) => !areMutuallyExclusive(earlier, heading))
      );

      if (secondPrimaryHeading) {
        return fail(
          "This render branch contains more than one h1.",
          "Render one page-level h1, then use h2-h6 in a logical outline. Verify the composed route in a browser.",
          {
            filePath: secondPrimaryHeading.filePath,
            line: secondPrimaryHeading.line,
          }
        );
      }

      for (let index = 1; index < scopeHeadings.length; index += 1) {
        const current = scopeHeadings[index];
        const previous = current
          ? scopeHeadings
              .slice(0, index)
              .findLast((earlier) => !areMutuallyExclusive(earlier, current))
          : undefined;

        if (!(previous && current)) {
          continue;
        }

        const hasComposedContentBetween = (
          compositionBoundariesByScope.get(current.scopeKey) ?? []
        ).some(
          (position) =>
            position > previous.position && position < current.position
        );

        if (!hasComposedContentBetween && current.level > previous.level + 1) {
          return fail(
            `Heading order jumps from h${previous.level} to h${current.level}.`,
            "Use the next heading level unless the rendered document outline supplies the missing level. Verify the composed route in a browser.",
            { filePath: current.filePath, line: current.line }
          );
        }
      }
    }

    return pass(
      `No obvious heading-order problems were found across ${headings.length} headings.`
    );
  },
  severity: "warning",
  title: "rendered heading structure is logical",
};

export { headingStructureSaneRule };
