import type { GraphDocument, GraphEdge, GraphVertex } from "@queryeer/api/graph";

export type TestOperator = {
  id: string;
  label: string;
  table?: string;
  index?: string;
  estimatedCost?: number;
  actualRows?: number;
  actualElapsedMs?: number;
  children?: TestOperator[];
};

/** A plan shaped like the SQL Server converter's: edges from child to parent, object and estimates groups. */
export function testPlan(id: string, root: TestOperator, extraEdges: GraphEdge[] = []): GraphDocument {
  const vertices: GraphVertex[] = [];
  const edges: GraphEdge[] = [];
  const visit = (operator: TestOperator, parentId?: string) => {
    const object = [
      ...(operator.table ? [{ id: "table", label: "Table", value: operator.table }] : []),
      ...(operator.index ? [{ id: "index", label: "Index", value: operator.index }] : [])
    ];
    const estimates = operator.estimatedCost === undefined ? [] : [{ id: "estimatedCost", label: "Estimated subtree cost", value: operator.estimatedCost }];
    const runtime = [
      ...(operator.actualRows === undefined ? [] : [{ id: "actualRows", label: "Actual rows", value: operator.actualRows }]),
      ...(operator.actualElapsedMs === undefined ? [] : [{ id: "actualElapsedMs", label: "Actual elapsed", value: operator.actualElapsedMs, unit: "ms" }])
    ];
    vertices.push({
      id: operator.id,
      label: operator.label,
      kind: operator.label,
      properties: [
        ...(object.length > 0 ? [{ id: "object", label: "Object", properties: object }] : []),
        ...(estimates.length > 0 ? [{ id: "estimates", label: "Estimates", properties: estimates }] : []),
        ...(runtime.length > 0 ? [{ id: "runtime", label: "Runtime", properties: runtime }] : [])
      ]
    });
    if (parentId) {
      edges.push({ id: `${operator.id}-${parentId}`, sourceVertexId: operator.id, targetVertexId: parentId });
    }
    for (const child of operator.children ?? []) {
      visit(child, operator.id);
    }
  };
  visit(root);
  return { id, vertices, edges: [...edges, ...extraEdges] };
}
