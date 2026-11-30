import type { ComponentId } from "./types";

/**
 * What one component declaration contributes to navigation relevance: whether
 * it renders a navigation-like element that resolves to no component, and the
 * components its JSX elements resolve to.
 */
interface NavigationRelevanceNode {
  mayRenderDirectly: boolean;
  targets: readonly ComponentId[];
}

interface NavigationRelevance {
  mayRenderNavigation: (ownerId: ComponentId, targetId: ComponentId) => boolean;
}

/** Results per component, indexed by the hop depth they were evaluated at. */
type DepthMemo = Map<ComponentId, (boolean | undefined)[]>;

interface RelevanceGraph {
  getNode: (componentId: ComponentId) => NavigationRelevanceNode;
  nodes: Map<ComponentId, NavigationRelevanceNode>;
  predecessors: Map<ComponentId, ComponentId[]>;
}

interface StrongComponents {
  componentOf: Map<ComponentId, number>;
  componentSizes: number[];
  indexes: Map<ComponentId, number>;
  lowLinks: Map<ComponentId, number>;
  onStack: Set<ComponentId>;
  stack: ComponentId[];
}

interface TarjanFrame {
  componentId: ComponentId;
  nextTarget: number;
}

interface OwnerScope {
  /** Components that can reach the owner, or null until first needed. */
  ancestors: Set<ComponentId> | null;
  ancestorsNodeCount: number;
  memo: DepthMemo;
  ownerId: ComponentId;
}

interface SearchState {
  components: StrongComponents;
  globalMemo: DepthMemo;
  graph: RelevanceGraph;
  maxHops: number;
  path: Set<ComponentId>;
  pathComponentCounts: Map<number, number>;
}

interface EvaluationScope {
  /** Null when no component in this search can reach the owner. */
  ancestors: Set<ComponentId> | null;
  owner: OwnerScope;
}

const getGraphNode = (
  graph: RelevanceGraph,
  componentId: ComponentId
): NavigationRelevanceNode => {
  const cached = graph.nodes.get(componentId);
  if (cached) {
    return cached;
  }

  const node = graph.getNode(componentId);
  graph.nodes.set(componentId, node);
  for (const target of node.targets) {
    const sources = graph.predecessors.get(target) ?? [];
    sources.push(componentId);
    graph.predecessors.set(target, sources);
  }
  return node;
};

const lowerLowLink = (
  components: StrongComponents,
  componentId: ComponentId,
  candidate: number
): void => {
  components.lowLinks.set(
    componentId,
    Math.min(components.lowLinks.get(componentId) ?? candidate, candidate)
  );
};

const openTarjanFrame = (
  components: StrongComponents,
  componentId: ComponentId,
  frames: TarjanFrame[]
): void => {
  const index = components.indexes.size;
  components.indexes.set(componentId, index);
  components.lowLinks.set(componentId, index);
  components.stack.push(componentId);
  components.onStack.add(componentId);
  frames.push({ componentId, nextTarget: 0 });
};

const closeTarjanFrame = (
  components: StrongComponents,
  frame: TarjanFrame
): void => {
  if (
    components.lowLinks.get(frame.componentId) !==
    components.indexes.get(frame.componentId)
  ) {
    return;
  }

  const component = components.componentSizes.length;
  let size = 0;
  let member = components.stack.pop();
  while (member !== undefined) {
    components.onStack.delete(member);
    components.componentOf.set(member, component);
    size += 1;
    if (member === frame.componentId) {
      break;
    }
    member = components.stack.pop();
  }
  components.componentSizes.push(size);
};

/**
 * Iterative Tarjan from `root`. Strongly connected components never change
 * once assigned, so new roots can be added incrementally.
 */
const assignStrongComponents = (
  graph: RelevanceGraph,
  components: StrongComponents,
  root: ComponentId
): void => {
  if (components.indexes.has(root)) {
    return;
  }

  const frames: TarjanFrame[] = [];
  openTarjanFrame(components, root, frames);

  for (let frame = frames.at(-1); frame; frame = frames.at(-1)) {
    const target = getGraphNode(graph, frame.componentId).targets[
      frame.nextTarget
    ];

    if (target === undefined) {
      frames.pop();
      const parent = frames.at(-1);
      if (parent) {
        lowerLowLink(
          components,
          parent.componentId,
          components.lowLinks.get(frame.componentId) ?? 0
        );
      }
      closeTarjanFrame(components, frame);
      continue;
    }

    frame.nextTarget += 1;
    if (!components.indexes.has(target)) {
      openTarjanFrame(components, target, frames);
    } else if (components.onStack.has(target)) {
      lowerLowLink(
        components,
        frame.componentId,
        components.indexes.get(target) ?? 0
      );
    }
  }
};

const getOwnerAncestors = (
  graph: RelevanceGraph,
  owner: OwnerScope
): Set<ComponentId> => {
  if (owner.ancestors && owner.ancestorsNodeCount === graph.nodes.size) {
    return owner.ancestors;
  }

  const ancestors = new Set<ComponentId>();
  const pending = [owner.ownerId];
  for (const componentId of pending) {
    for (const source of graph.predecessors.get(componentId) ?? []) {
      if (!ancestors.has(source)) {
        ancestors.add(source);
        pending.push(source);
      }
    }
  }

  owner.ancestors = ancestors;
  owner.ancestorsNodeCount = graph.nodes.size;
  return ancestors;
};

const changePathComponentCount = (
  search: SearchState,
  component: number,
  delta: number
): void => {
  const count = (search.pathComponentCounts.get(component) ?? 0) + delta;
  if (count === 0) {
    search.pathComponentCounts.delete(component);
  } else {
    search.pathComponentCounts.set(component, count);
  }
};

/**
 * A memo entry for (component, depth) is only valid when no other member of
 * the component's strongly connected component is on the current path. The
 * result then depends on the owner only when the component can reach it.
 */
const selectMemo = (
  search: SearchState,
  scope: EvaluationScope,
  componentId: ComponentId,
  component: number
): DepthMemo | null => {
  if (search.pathComponentCounts.has(component)) {
    return null;
  }

  return scope.ancestors?.has(componentId)
    ? scope.owner.memo
    : search.globalMemo;
};

const evaluateRelevance = (
  search: SearchState,
  scope: EvaluationScope,
  componentId: ComponentId,
  depth: number
): boolean => {
  if (componentId === scope.owner.ownerId || search.path.has(componentId)) {
    return false;
  }

  if (depth >= search.maxHops) {
    return true;
  }

  const node = getGraphNode(search.graph, componentId);
  if (node.mayRenderDirectly) {
    return true;
  }

  const component = search.components.componentOf.get(componentId) ?? -1;
  const memo = selectMemo(search, scope, componentId, component);
  const cached = memo?.get(componentId)?.[depth];
  if (cached !== undefined) {
    return cached;
  }

  search.path.add(componentId);
  changePathComponentCount(search, component, 1);
  const result = node.targets.some((target) =>
    evaluateRelevance(search, scope, target, depth + 1)
  );
  search.path.delete(componentId);
  changePathComponentCount(search, component, -1);

  if (memo) {
    const depthResults = memo.get(componentId) ?? [];
    depthResults[depth] = result;
    memo.set(componentId, depthResults);
  }
  return result;
};

/**
 * Answers whether a component rendered by `ownerId` may render navigation,
 * with exactly the semantics of this path-scoped recursion:
 *
 *   relevant(C, visited, depth) =
 *     false                                     if C is in visited
 *     true                                      if depth >= maxHops
 *     direct(C) || some T in targets(C):
 *       relevant(T, visited + C, depth + 1)     otherwise
 *
 *   mayRenderNavigation(owner, T) = relevant(T, {owner}, 0)
 *
 * Run as written, that recursion re-expands a shared component on every path
 * that reaches it, which is exponential on diamond-shaped component DAGs.
 *
 * The result for C only depends on the members of `visited` that C can reach.
 * A path ancestor can only be reachable from C if it shares C's strongly
 * connected component. So when the path holds no other member of C's
 * component, the only reachable member of `visited` can be the owner, and the
 * result depends on C and the depth alone, plus the owner when C can reach
 * it. Those entries are memoized: globally when C cannot reach the owner, per
 * owner otherwise. The path-scoped search only runs inside non-trivial
 * strongly connected components, where simple-path constraints can change
 * the answer.
 */
const createNavigationRelevance = (
  componentIds: Iterable<ComponentId>,
  getNode: (componentId: ComponentId) => NavigationRelevanceNode,
  maxHops: number
): NavigationRelevance => {
  const graph: RelevanceGraph = {
    getNode,
    nodes: new Map(),
    predecessors: new Map(),
  };
  const components: StrongComponents = {
    componentOf: new Map(),
    componentSizes: [],
    indexes: new Map(),
    lowLinks: new Map(),
    onStack: new Set(),
    stack: [],
  };
  for (const componentId of componentIds) {
    assignStrongComponents(graph, components, componentId);
  }

  const search: SearchState = {
    components,
    globalMemo: new Map(),
    graph,
    maxHops,
    path: new Set(),
    pathComponentCounts: new Map(),
  };
  let ownerScope: OwnerScope | null = null;

  const mayRenderNavigation = (
    ownerId: ComponentId,
    targetId: ComponentId
  ): boolean => {
    assignStrongComponents(graph, components, ownerId);
    assignStrongComponents(graph, components, targetId);

    if (ownerScope?.ownerId !== ownerId) {
      ownerScope = {
        ancestors: null,
        ancestorsNodeCount: 0,
        memo: new Map(),
        ownerId,
      };
    }

    // When the owner is alone in its strongly connected component and renders
    // the target directly, the target cannot reach the owner (that would form
    // a cycle through the owner), so no component in the search can either.
    const ownerComponent = components.componentOf.get(ownerId) ?? -1;
    const targetCannotReachOwner =
      components.componentSizes[ownerComponent] === 1 &&
      getGraphNode(graph, ownerId).targets.includes(targetId);

    return evaluateRelevance(
      search,
      {
        ancestors: targetCannotReachOwner
          ? null
          : getOwnerAncestors(graph, ownerScope),
        owner: ownerScope,
      },
      targetId,
      0
    );
  };

  return { mayRenderNavigation };
};

export type { NavigationRelevance, NavigationRelevanceNode };
export { createNavigationRelevance };
