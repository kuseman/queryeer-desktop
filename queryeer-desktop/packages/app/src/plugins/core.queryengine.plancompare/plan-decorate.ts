import type { GraphDocument, GraphVertex } from "@queryeer/api/graph";
import type { GraphVertexOverlay } from "@queryeer/api/graph/GraphDocument.js";
import type { Change, MetricDelta, VertexDiff } from "./plan-diff";

export const COMPARE_COLORS = {
  better: "#22c55e",
  worse: "#ef4444",
  changed: "#f59e0b",
  only: "#94a3b8"
} as const;

export type CompareSide = "A" | "B";

/** E.g. `22.5× less`, `1.25× more`, `from 0`, `to 0`: the same number both ways round. */
export function formatChange(change: Change | undefined): string {
  if (!change) {
    return "";
  }
  if (!Number.isFinite(change.factor)) {
    return change.direction === "more" ? "from 0" : "to 0";
  }
  const digits = change.factor < 2 ? 2 : change.factor < 100 ? 1 : 0;
  return `${change.factor.toLocaleString(undefined, { maximumFractionDigits: digits })}× ${change.direction}`;
}

function strongest(metrics: MetricDelta[]): MetricDelta | undefined {
  return metrics
    .filter((metric) => metric.significant)
    .sort((x, y) => weight(y) - weight(x))[0];
}

function weight(metric: MetricDelta): number {
  // Worse first, then the biggest change
  const factor = metric.change?.factor ?? 1;
  const magnitude = Number.isFinite(factor) ? factor : 1e9;
  return (metric.verdict === "worse" ? 1e12 : 0) + magnitude;
}

/**
 * A copy of one side's plan for the compare view: changed operators get a coloured border, their biggest change in
 * the description line and every change in a badge's tooltip; operators of only this side get a grey border and an
 * "Only in A/B" badge. The graph's id becomes `graphId`, so the two sides have selections of their own.
 */
export function decorateComparedPlan(
  graph: GraphDocument,
  side: CompareSide,
  graphId: string,
  diffs: Map<string, VertexDiff>,
  otherSide: Map<string, GraphVertex>
): GraphDocument {
  return {
    ...graph,
    id: graphId,
    vertices: graph.vertices.map((vertex) => decorateVertex(vertex, side, diffs.get(vertex.id), otherSide))
  };
}

function decorateVertex(vertex: GraphVertex, side: CompareSide, diff: VertexDiff | undefined, otherSide: Map<string, GraphVertex>): GraphVertex {
  const otherId = side === "A" ? diff?.bId : diff?.aId;
  if (!diff || otherId === undefined) {
    return withBadge(vertex, COMPARE_COLORS.only, {
      id: "compare-only",
      kind: "info",
      label: `Only in ${side}`,
      title: `Only in plan ${side}`
    });
  }
  const notes: string[] = [];
  let color: string | undefined;
  if (diff.operatorChanged) {
    const other = otherSide.get(otherId);
    // The kind when only it changed: the same label either side says nothing
    const name = (operator: GraphVertex | undefined) =>
      (operator?.label === vertex.label ? operator?.kind : operator?.label) ?? "?";
    notes.push(side === "A" ? `→ ${name(other)}` : `was ${name(other)}`);
    color = COMPARE_COLORS.changed;
  }
  const top = strongest(diff.metrics);
  if (top) {
    notes.push(`${formatChange(top.change)} ${top.label.toLowerCase()}`);
    color ??= top.verdict === "better" ? COMPARE_COLORS.better : top.verdict === "worse" ? COMPARE_COLORS.worse : undefined;
  }
  if (notes.length === 0) {
    return vertex;
  }
  const changes = diff.metrics
    .filter((metric) => metric.delta !== undefined && metric.delta !== 0)
    .map((metric) => `${metric.label}: ${formatValue(metric.a, metric.unit)} → ${formatValue(metric.b, metric.unit)} (${formatChange(metric.change)})`);
  const decorated = withBadge(vertex, color, {
    id: "compare-delta",
    kind: top?.verdict === "worse" ? "warning" : "custom",
    label: notes.join(", "),
    title: [diff.operatorChanged ? `Operator: ${notes[0]}` : "", ...changes].filter(Boolean).join("\n")
  });
  return {
    ...decorated,
    description: [vertex.description, notes.join(" · ")].filter(Boolean).join(" · ")
  };
}

function withBadge(vertex: GraphVertex, borderColor: string | undefined, overlay: GraphVertexOverlay): GraphVertex {
  return {
    ...vertex,
    style: borderColor ? { ...vertex.style, borderColor } : vertex.style,
    overlays: [...(vertex.overlays ?? []), overlay]
  } as GraphVertex;
}

export function formatValue(value: number | undefined, unit?: string): string {
  if (value === undefined) {
    return "—";
  }
  const rounded = Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 4 });
  return unit ? `${rounded} ${unit}` : rounded;
}
