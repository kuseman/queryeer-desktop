import type { GraphDocument, GraphPropertyValue, GraphVertex } from "@queryeer/api/graph";

/** How two plans' operators correspond: pairs by vertex id, and the vertices of each side without a pair. */
export type PlanMatch = {
  /** A's vertex id → B's vertex id. */
  aToB: Map<string, string>;
  /** B's vertex id → A's vertex id. */
  bToA: Map<string, string>;
  onlyInA: Set<string>;
  onlyInB: Set<string>;
  /** A's edge id → B's edge id, for edges whose both ends matched. */
  edgesAToB: Map<string, string>;
};

export type PlanTree = {
  roots: string[];
  /** Children in their order in the plan. */
  children: Map<string, string[]>;
  vertices: Map<string, GraphVertex>;
};

/**
 * A plan's operator tree. Each vertex's first edge to or from another vertex says who its parent is: plans draw edges
 * from child to parent (data flows to the consumer), or from parent to child; the direction with fewer roots wins.
 * Later edges, e.g. a spool's edge to the spool it reads, are not part of the tree.
 */
export function planTree(graph: GraphDocument): PlanTree {
  const vertices = new Map(graph.vertices.map((vertex) => [vertex.id, vertex]));
  const childToParent = parents(graph, "source");
  const parentToChild = parents(graph, "target");
  const rootsUp = graph.vertices.filter((vertex) => !childToParent.has(vertex.id)).length;
  const rootsDown = graph.vertices.filter((vertex) => !parentToChild.has(vertex.id)).length;
  const parentOf = rootsDown < rootsUp ? parentToChild : childToParent;

  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const vertex of graph.vertices) {
    const parent = parentOf.get(vertex.id);
    if (parent === undefined || hasCycle(vertex.id, parentOf)) {
      roots.push(vertex.id);
      continue;
    }
    const siblings = children.get(parent) ?? [];
    siblings.push(vertex.id);
    children.set(parent, siblings);
  }
  return { roots, children, vertices };
}

/** The parent of each vertex by its first edge, reading `childEnd` as the child's end of an edge. */
function parents(graph: GraphDocument, childEnd: "source" | "target"): Map<string, string> {
  const ids = new Set(graph.vertices.map((vertex) => vertex.id));
  const result = new Map<string, string>();
  for (const edge of graph.edges) {
    const child = childEnd === "source" ? edge.sourceVertexId : edge.targetVertexId;
    const parent = childEnd === "source" ? edge.targetVertexId : edge.sourceVertexId;
    if (child !== parent && ids.has(child) && ids.has(parent) && !result.has(child)) {
      result.set(child, parent);
    }
  }
  return result;
}

function hasCycle(start: string, parentOf: Map<string, string>): boolean {
  const seen = new Set<string>([start]);
  let current = parentOf.get(start);
  while (current !== undefined) {
    if (seen.has(current)) {
      return true;
    }
    seen.add(current);
    current = parentOf.get(current);
  }
  return false;
}

/** The first property with this id in any of the vertex's groups. */
export function vertexProperty(vertex: GraphVertex, propertyId: string): GraphPropertyValue | undefined {
  for (const group of vertex.properties ?? []) {
    const property = group.properties.find((candidate) => candidate.id === propertyId);
    if (property) {
      return property.value;
    }
  }
  return undefined;
}

function text(value: GraphPropertyValue | undefined): string {
  return value === undefined || value === null ? "" : String(value).toLowerCase();
}

/** The table or object an operator reads or writes; empty when it has none. */
export function objectOf(vertex: GraphVertex): string {
  return text(vertexProperty(vertex, "table")) || text(vertexProperty(vertex, "object"));
}

/** The object with its index, e.g. `orders|ix_orders_customer`. */
function objectWithIndex(vertex: GraphVertex): string {
  const object = objectOf(vertex);
  return object ? `${object}|${text(vertexProperty(vertex, "index"))}` : "";
}

type Rule = (a: GraphVertex, b: GraphVertex) => boolean;

/**
 * Matches two plans' operators, from the roots down: under a matched pair, children pair by the dialect's key; then by
 * operator and object with index; then by operator, in their order; then by object (e.g. a scan that became a seek
 * of the same table); and a last child left on each side pairs with the other. The rest is only in A or only in B.
 * Vertex ids are never compared: they are stable within one plan only.
 */
export function matchPlans(a: GraphDocument, b: GraphDocument, matchKey?: (vertex: GraphVertex) => string | undefined): PlanMatch {
  const treeA = planTree(a);
  const treeB = planTree(b);
  const match: PlanMatch = { aToB: new Map(), bToA: new Map(), onlyInA: new Set(), onlyInB: new Set(), edgesAToB: new Map() };

  const safeKey = (vertex: GraphVertex): string | undefined => {
    try {
      return matchKey?.(vertex);
    } catch (error) {
      console.error("[queryplan] A dialect's plan match key failed", error);
      return undefined;
    }
  };
  const rules: Rule[] = [
    ...(matchKey ? [(x: GraphVertex, y: GraphVertex) => {
      const key = safeKey(x);
      return key !== undefined && key === safeKey(y);
    }] : []),
    (x, y) => x.label === y.label && objectWithIndex(x) !== "" && objectWithIndex(x) === objectWithIndex(y),
    (x, y) => x.label === y.label,
    (x, y) => objectOf(x) !== "" && objectOf(x) === objectOf(y)
  ];

  const pairUp = (idsA: string[], idsB: string[]): [string, string][] => {
    const leftA = [...idsA];
    const leftB = [...idsB];
    const pairs: [string, string][] = [];
    for (const rule of rules) {
      for (const idA of [...leftA]) {
        const vertexA = treeA.vertices.get(idA)!;
        const index = leftB.findIndex((idB) => rule(vertexA, treeB.vertices.get(idB)!));
        if (index >= 0) {
          pairs.push([idA, leftB[index]!]);
          leftA.splice(leftA.indexOf(idA), 1);
          leftB.splice(index, 1);
        }
      }
    }
    if (leftA.length === 1 && leftB.length === 1) {
      pairs.push([leftA[0]!, leftB[0]!]);
    }
    return pairs;
  };

  const queue = pairUp(treeA.roots, treeB.roots);
  while (queue.length > 0) {
    const [idA, idB] = queue.shift()!;
    match.aToB.set(idA, idB);
    match.bToA.set(idB, idA);
    queue.push(...pairUp(treeA.children.get(idA) ?? [], treeB.children.get(idB) ?? []));
  }
  for (const vertex of a.vertices) {
    if (!match.aToB.has(vertex.id)) {
      match.onlyInA.add(vertex.id);
    }
  }
  for (const vertex of b.vertices) {
    if (!match.bToA.has(vertex.id)) {
      match.onlyInB.add(vertex.id);
    }
  }

  const edgesB = new Map(b.edges.map((edge) => [`${edge.sourceVertexId}\u0000${edge.targetVertexId}`, edge.id]));
  for (const edge of a.edges) {
    const source = match.aToB.get(edge.sourceVertexId);
    const target = match.aToB.get(edge.targetVertexId);
    const edgeB = source !== undefined && target !== undefined ? edgesB.get(`${source}\u0000${target}`) : undefined;
    if (edgeB !== undefined) {
      match.edgesAToB.set(edge.id, edgeB);
    }
  }
  return match;
}
