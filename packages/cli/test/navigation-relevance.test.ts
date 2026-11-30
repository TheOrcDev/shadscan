import { describe, expect, it } from "vitest";
import {
  createNavigationRelevance,
  type NavigationRelevanceNode,
} from "../src/component-render-graph/navigation-relevance";

type Graph = Map<string, NavigationRelevanceNode>;

const MAX_HOPS = 32;

const createGraph = (
  edges: Record<string, string[]>,
  directIds: string[] = []
): Graph => {
  const graph: Graph = new Map();
  for (const [id, targets] of Object.entries(edges)) {
    graph.set(id, { mayRenderDirectly: directIds.includes(id), targets });
  }
  return graph;
};

const createRelevance = (graph: Graph, maxHops = MAX_HOPS) =>
  createNavigationRelevance(
    [...graph.keys()],
    (id) => graph.get(id) ?? { mayRenderDirectly: false, targets: [] },
    maxHops
  );

// The path-scoped recursion the memoized evaluator must match exactly.
const referenceMayRenderNavigation = (
  graph: Graph,
  ownerId: string,
  targetId: string,
  maxHops = MAX_HOPS
): boolean => {
  const visit = (id: string, visited: Set<string>, depth: number): boolean => {
    if (visited.has(id)) {
      return false;
    }
    if (depth >= maxHops) {
      return true;
    }
    const node = graph.get(id);
    if (!node) {
      return false;
    }
    const nextVisited = new Set([...visited, id]);
    return (
      node.mayRenderDirectly ||
      node.targets.some((target) => visit(target, nextVisited, depth + 1))
    );
  };

  return visit(targetId, new Set([ownerId]), 0);
};

// Layers of `width` components where every component renders every component
// of the next layer: the number of paths grows as width^depth.
const createDiamondGraph = (
  depth: number,
  width: number,
  bottomIsDirect: boolean
): Graph => {
  const id = (layer: number, index: number) => `L${layer}.${index}`;
  const edges: Record<string, string[]> = { Owner: [id(0, 0)] };
  for (let layer = 0; layer <= depth; layer += 1) {
    for (let index = 0; index < width; index += 1) {
      edges[id(layer, index)] =
        layer === depth
          ? []
          : Array.from({ length: width }, (_, next) => id(layer + 1, next));
    }
  }
  const directIds = bottomIsDirect
    ? Array.from({ length: width }, (_, index) => id(depth, index))
    : [];
  return createGraph(edges, directIds);
};

const createRandom = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

describe("navigation relevance", () => {
  it("matches the path-scoped recursion on a shallow diamond", () => {
    for (const bottomIsDirect of [false, true]) {
      const graph = createDiamondGraph(4, 2, bottomIsDirect);
      const relevance = createRelevance(graph);

      for (const ownerId of graph.keys()) {
        for (const targetId of graph.keys()) {
          expect(relevance.mayRenderNavigation(ownerId, targetId)).toBe(
            referenceMayRenderNavigation(graph, ownerId, targetId)
          );
        }
      }
    }
  });

  it("evaluates deep diamond DAGs without re-expanding shared components", () => {
    // 3^30 paths: the unmemoized recursion would never finish.
    const relevance = createRelevance(createDiamondGraph(30, 3, false));
    expect(relevance.mayRenderNavigation("Owner", "L0.0")).toBe(false);

    const directBottom = createRelevance(createDiamondGraph(30, 3, true));
    expect(directBottom.mayRenderNavigation("Owner", "L0.0")).toBe(true);

    // A chain deeper than the hop budget is treated as possibly relevant.
    const beyondBudget = createRelevance(createDiamondGraph(40, 3, false));
    expect(beyondBudget.mayRenderNavigation("Owner", "L0.0")).toBe(true);
    expect(beyondBudget.mayRenderNavigation("Owner", "L9.0")).toBe(false);
    expect(beyondBudget.mayRenderNavigation("Owner", "L8.0")).toBe(true);
  });

  it("cuts cycles at components already on the path, including the owner", () => {
    const graph = createGraph(
      {
        A: ["B"],
        B: ["A", "C"],
        C: ["B"],
        Leaf: [],
        Nav: [],
        Owner: ["A"],
        Tree: ["TreeNode", "Leaf"],
        TreeNode: ["Tree", "Nav"],
      },
      ["Nav"]
    );
    const relevance = createRelevance(graph);

    expect(relevance.mayRenderNavigation("Owner", "A")).toBe(false);
    expect(relevance.mayRenderNavigation("A", "B")).toBe(false);
    expect(relevance.mayRenderNavigation("A", "A")).toBe(false);
    expect(relevance.mayRenderNavigation("Tree", "TreeNode")).toBe(true);
    expect(relevance.mayRenderNavigation("TreeNode", "Tree")).toBe(false);
    expect(relevance.mayRenderNavigation("Owner", "Tree")).toBe(true);
  });

  it("treats simple paths through cycles that exceed the hop budget as relevant", () => {
    const ring: Record<string, string[]> = {};
    const ringSize = 40;
    for (let index = 0; index < ringSize; index += 1) {
      ring[`R${index}`] = [`R${(index + 1) % ringSize}`];
    }
    const graph = createGraph(ring);
    const relevance = createRelevance(graph);

    // From R(k) the longest simple path stops before the owner R0 after
    // 39 - k hops, so it reaches the 32-hop budget only for k <= 7.
    expect(relevance.mayRenderNavigation("R0", "R1")).toBe(true);
    expect(relevance.mayRenderNavigation("R0", "R7")).toBe(true);
    expect(relevance.mayRenderNavigation("R0", "R8")).toBe(false);
    // Without the owner on the ring every start has a 39-hop simple path.
    expect(relevance.mayRenderNavigation("Outside", "R8")).toBe(true);
    for (const targetId of ["R1", "R7", "R8"]) {
      expect(relevance.mayRenderNavigation("R0", targetId)).toBe(
        referenceMayRenderNavigation(graph, "R0", targetId)
      );
    }
  });

  it("matches the path-scoped recursion on random cyclic and acyclic graphs", () => {
    const random = createRandom(20_260_101);

    for (let iteration = 0; iteration < 400; iteration += 1) {
      const size = 1 + Math.floor(random() * 7);
      const maxHops = 1 + Math.floor(random() * 6);
      const acyclic = random() < 0.3;
      const edgeChance = random() * 0.6;
      const ids = Array.from({ length: size }, (_, index) => `C${index}`);
      const edges: Record<string, string[]> = {};
      const directIds: string[] = [];
      for (const [index, id] of ids.entries()) {
        edges[id] = ids.filter(
          (_, targetIndex) =>
            (!acyclic || targetIndex > index) && random() < edgeChance
        );
        if (random() < 0.12) {
          directIds.push(id);
        }
      }
      const graph = createGraph(edges, directIds);
      const relevance = createRelevance(graph, maxHops);
      const pairs = ids.flatMap((ownerId) =>
        ids.map((targetId) => [ownerId, targetId] as const)
      );
      // Interleave owners so owner-scoped memo reuse and resets are exercised.
      for (let index = pairs.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(random() * (index + 1));
        const pair = pairs[index];
        const swapPair = pairs[swapIndex];
        if (pair && swapPair) {
          pairs[index] = swapPair;
          pairs[swapIndex] = pair;
        }
      }

      for (const [ownerId, targetId] of pairs) {
        expect(
          relevance.mayRenderNavigation(ownerId, targetId),
          JSON.stringify({ directIds, edges, maxHops, ownerId, targetId })
        ).toBe(referenceMayRenderNavigation(graph, ownerId, targetId, maxHops));
      }
    }
  });
});
