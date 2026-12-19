import type { GraphDocument, GraphProperty, GraphPropertyValue, GraphVertex } from "@queryeer/api/graph";
import type { QueryPlanCompareMetric, QueryPlanCompareSupport } from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import type { PlanMatch } from "./plan-match";
import { planTree, vertexProperty } from "./plan-match";

/** A change by at least this factor gets a badge (when it is also over the metric's absolute minimum). */
export const BADGE_FACTOR_THRESHOLD = 1.25;

/**
 * How much a value changed from A to B, the same both ways round: the larger over the smaller (Infinity from or to
 * 0) and whether B is less or more. 900 → 40 is 22.5× less, 40 → 900 22.5× more.
 */
export type Change = { factor: number; direction: "less" | "more" };

/** The change from `a` to `b`; undefined when they are the same, or of opposite signs, where no factor fits. */
export function changeOf(a: number, b: number): Change | undefined {
  if (a === b || a * b < 0) {
    return undefined;
  }
  const direction = Math.abs(b) < Math.abs(a) ? "less" : "more";
  const [small, large] = [Math.min(Math.abs(a), Math.abs(b)), Math.max(Math.abs(a), Math.abs(b))];
  return { factor: small === 0 ? Number.POSITIVE_INFINITY : large / small, direction };
}

/** Core's metrics: those of the SQL Server converter and the well-known statement totals. */
export const CORE_COMPARE_METRICS: readonly QueryPlanCompareMetric[] = [
  { propertyId: "estimatedCost", direction: "lowerIsBetter", absoluteMinimum: 0.01 },
  { propertyId: "estimatedCostPercent", direction: "lowerIsBetter", absoluteMinimum: 5 },
  { propertyId: "actualElapsedMs", direction: "lowerIsBetter", absoluteMinimum: 1 },
  { propertyId: "actualRowsRead", direction: "lowerIsBetter", absoluteMinimum: 100 },
  { propertyId: "estimatedRows", direction: "neutral", absoluteMinimum: 100 },
  { propertyId: "actualRows", direction: "neutral", absoluteMinimum: 100 },
  { propertyId: "cpuMs", direction: "lowerIsBetter", absoluteMinimum: 1 },
  { propertyId: "elapsedMs", direction: "lowerIsBetter", absoluteMinimum: 1 },
  { propertyId: "logicalReads", direction: "lowerIsBetter", absoluteMinimum: 10 },
  { propertyId: "physicalReads", direction: "lowerIsBetter", absoluteMinimum: 10 },
  { propertyId: "memoryGrantKb", direction: "lowerIsBetter", absoluteMinimum: 64 },
  { propertyId: "compileMs", direction: "lowerIsBetter", absoluteMinimum: 1 },
  { propertyId: "durationMs", direction: "lowerIsBetter", absoluteMinimum: 1 },
  { propertyId: "rowCount", direction: "neutral", absoluteMinimum: 0 }
];

/** Core's metrics with the dialect's: a dialect metric with a core metric's property id replaces it. */
export function compareMetrics(support?: QueryPlanCompareSupport): QueryPlanCompareMetric[] {
  const byId = new Map(CORE_COMPARE_METRICS.map((metric) => [metric.propertyId, metric]));
  for (const metric of support?.metrics ?? []) {
    if (metric && typeof metric.propertyId === "string") {
      byId.set(metric.propertyId, metric);
    }
  }
  return [...byId.values()];
}

export type Verdict = "better" | "worse" | "neutral" | "same";

export type MetricDelta = {
  propertyId: string;
  label: string;
  unit?: string;
  a?: number;
  b?: number;
  /** b - a, when both are numbers. */
  delta?: number;
  /** The change from a to b, when both are numbers and differ. */
  change?: Change;
  verdict: Verdict;
  /** Whether the change is big enough for a badge on the vertex. */
  significant: boolean;
};

export function compareValues(metric: QueryPlanCompareMetric, label: string, a: number | undefined, b: number | undefined, unit?: string): MetricDelta {
  const result: MetricDelta = { propertyId: metric.propertyId, label, verdict: "same", significant: false };
  if (unit !== undefined) {
    result.unit = unit;
  }
  if (a !== undefined) {
    result.a = a;
  }
  if (b !== undefined) {
    result.b = b;
  }
  if (a === undefined || b === undefined) {
    return result;
  }
  const delta = b - a;
  const change = changeOf(a, b);
  result.delta = delta;
  if (change) {
    result.change = change;
  }
  if (delta === 0) {
    return result;
  }
  const lowerIsBetter = metric.direction === "lowerIsBetter";
  result.verdict = metric.direction === "neutral" ? "neutral" : (delta < 0) === lowerIsBetter ? "better" : "worse";
  result.significant = (change === undefined || change.factor >= BADGE_FACTOR_THRESHOLD) && Math.abs(delta) > (metric.absoluteMinimum ?? 0);
  return result;
}

function numeric(value: GraphPropertyValue | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function findProperty(vertex: GraphVertex | undefined, propertyId: string): GraphProperty | undefined {
  for (const group of vertex?.properties ?? []) {
    const property = group.properties.find((candidate) => candidate.id === propertyId);
    if (property) {
      return property;
    }
  }
  return undefined;
}

export type VertexDiff = {
  aId?: string;
  bId?: string;
  /** The operator changed, e.g. Index Scan → Index Seek. */
  operatorChanged: boolean;
  /** Every metric either side has. */
  metrics: MetricDelta[];
};

/** Whether two plans differ: an operator changed or is in one plan only, or a change is big enough for a badge. */
export function plansDiffer(diffs: Iterable<VertexDiff>, totals: readonly MetricDelta[]): boolean {
  for (const diff of diffs) {
    if (diff.operatorChanged || diff.aId === undefined || diff.bId === undefined || diff.metrics.some((metric) => metric.significant)) {
      return true;
    }
  }
  return totals.some((total) => total.significant);
}

/** The metric deltas of a pair of vertices, or of one vertex of one side. */
export function diffVertices(a: GraphVertex | undefined, b: GraphVertex | undefined, metrics: readonly QueryPlanCompareMetric[]): VertexDiff {
  const result: VertexDiff = { operatorChanged: Boolean(a && b && (a.label !== b.label || a.kind !== b.kind)), metrics: [] };
  if (a) {
    result.aId = a.id;
  }
  if (b) {
    result.bId = b.id;
  }
  for (const metric of metrics) {
    const propertyA = findProperty(a, metric.propertyId);
    const propertyB = findProperty(b, metric.propertyId);
    if (!propertyA && !propertyB) {
      continue;
    }
    const label = propertyA?.label ?? propertyB?.label ?? metric.propertyId;
    const unit = propertyA?.unit ?? propertyB?.unit;
    result.metrics.push(compareValues(metric, label, numeric(propertyA?.value), numeric(propertyB?.value), unit));
  }
  return result;
}

export type PlanTotal = { id: string; label: string; value: number; unit?: string };

/**
 * A plan's totals for the compare header: the document's properties (e.g. a backend's `statement` group), the run's
 * duration and rows, and the root operator's estimated cost and actual rows.
 */
export function planTotals(graph: GraphDocument, run: { durationMs?: number; rowCount?: number }): PlanTotal[] {
  const totals = new Map<string, PlanTotal>();
  const add = (id: string, label: string, value: number | undefined, unit?: string) => {
    if (value !== undefined && !totals.has(id)) {
      totals.set(id, unit === undefined ? { id, label, value } : { id, label, value, unit });
    }
  };
  for (const group of graph.properties ?? []) {
    for (const property of group.properties) {
      add(property.id, property.label, numeric(property.value), property.unit);
    }
  }
  add("durationMs", "Duration", run.durationMs, "ms");
  add("rowCount", "Rows returned", run.rowCount);
  const tree = planTree(graph);
  const root = tree.roots.length === 1 ? tree.vertices.get(tree.roots[0]!) : undefined;
  if (root) {
    add("estimatedCost", "Estimated cost", numeric(vertexProperty(root, "estimatedCost")));
    add("actualRows", "Actual rows (root)", numeric(vertexProperty(root, "actualRows")));
  }
  return [...totals.values()];
}

/** The totals of both plans side by side, A's order first. */
export function diffTotals(a: PlanTotal[], b: PlanTotal[], metrics: readonly QueryPlanCompareMetric[]): MetricDelta[] {
  const byId = new Map(metrics.map((metric) => [metric.propertyId, metric]));
  const bById = new Map(b.map((total) => [total.id, total]));
  const ids = [...new Set([...a.map((total) => total.id), ...b.map((total) => total.id)])];
  const aById = new Map(a.map((total) => [total.id, total]));
  return ids.map((id) => {
    const totalA = aById.get(id);
    const totalB = bById.get(id);
    const metric = byId.get(id) ?? { propertyId: id, direction: "neutral" as const };
    return compareValues(metric, totalA?.label ?? totalB?.label ?? id, totalA?.value, totalB?.value, totalA?.unit ?? totalB?.unit);
  });
}

/** Every vertex's diff, by side: what the badges and the property table show. */
export function diffPlans(a: GraphDocument, b: GraphDocument, match: PlanMatch, metrics: readonly QueryPlanCompareMetric[]): {
  byA: Map<string, VertexDiff>;
  byB: Map<string, VertexDiff>;
} {
  const verticesB = new Map(b.vertices.map((vertex) => [vertex.id, vertex]));
  const byA = new Map<string, VertexDiff>();
  const byB = new Map<string, VertexDiff>();
  for (const vertex of a.vertices) {
    const pairId = match.aToB.get(vertex.id);
    const diff = diffVertices(vertex, pairId !== undefined ? verticesB.get(pairId) : undefined, metrics);
    byA.set(vertex.id, diff);
    if (pairId !== undefined) {
      byB.set(pairId, diff);
    }
  }
  for (const vertex of b.vertices) {
    if (!byB.has(vertex.id)) {
      byB.set(vertex.id, diffVertices(undefined, vertex, metrics));
    }
  }
  return { byA, byB };
}
