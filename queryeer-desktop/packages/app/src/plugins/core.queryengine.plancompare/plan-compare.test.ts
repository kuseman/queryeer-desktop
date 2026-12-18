import { describe, expect, it } from "vitest";
import type { GraphDocument } from "@queryeer/api/graph";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { decorateComparedPlan, formatChange, COMPARE_COLORS } from "./plan-decorate";
import { changeOf, compareMetrics, compareValues, diffPlans, diffTotals, diffVertices, planTotals, plansDiffer } from "./plan-diff";
import { matchPlans, planTree } from "./plan-match";
import { compareWarnings, findPreviousPlanRun, initialStatements, latestPlanRun, pickStatement } from "./plan-runs";
import { testPlan } from "../core.queryengine/query-plan/test-plans";

/** select … from orders o join customers c: a scan of customers, then with FORCESEEK a seek plus a key lookup. */
const SCAN = testPlan("a", {
  id: "relop-0", label: "Hash Match", estimatedCost: 12, actualElapsedMs: 900, children: [
    { id: "relop-1", label: "Clustered Index Scan", table: "Orders", index: "PK_Orders", actualRows: 1000 },
    { id: "relop-2", label: "Clustered Index Scan", table: "Customers", index: "PK_Customers", actualRows: 500_000, actualElapsedMs: 800 }
  ]
});
const SEEK = testPlan("b", {
  id: "relop-0", label: "Nested Loops", estimatedCost: 3, actualElapsedMs: 40, children: [
    { id: "relop-1", label: "Clustered Index Scan", table: "orders", index: "pk_orders", actualRows: 1000 },
    {
      id: "relop-2", label: "Nested Loops", children: [
        { id: "relop-3", label: "Index Seek", table: "Customers", index: "IX_Customers_Id", actualRows: 1000, actualElapsedMs: 5 },
        { id: "relop-4", label: "Key Lookup", table: "Customers", index: "PK_Customers", actualRows: 1000 }
      ]
    }
  ]
});

describe("planTree", () => {
  it("reads edges from child to parent, and a spool's second edge is not part of the tree", () => {
    const plan = testPlan("p", { id: "root", label: "Root", children: [{ id: "spool", label: "Table Spool" }, { id: "reader", label: "Table Spool" }] }, [
      { id: "spool-target", sourceVertexId: "reader", targetVertexId: "spool", kind: "spool target" }
    ]);
    const tree = planTree(plan);
    expect(tree.roots).toEqual(["root"]);
    expect(tree.children.get("root")).toEqual(["spool", "reader"]);
  });

  it("reads edges from parent to child too", () => {
    const plan: GraphDocument = {
      id: "p",
      vertices: [{ id: "r", label: "R" }, { id: "x", label: "X" }, { id: "y", label: "Y" }],
      edges: [{ id: "1", sourceVertexId: "r", targetVertexId: "x" }, { id: "2", sourceVertexId: "r", targetVertexId: "y" }]
    };
    expect(planTree(plan).roots).toEqual(["r"]);
    expect(planTree(plan).children.get("r")).toEqual(["x", "y"]);
  });
});

describe("matchPlans", () => {
  it("matches the same plan operator by operator", () => {
    const match = matchPlans(SCAN, testPlan("copy", { id: "x0", label: "Hash Match", children: [
      { id: "x1", label: "Clustered Index Scan", table: "Orders", index: "PK_Orders" },
      { id: "x2", label: "Clustered Index Scan", table: "Customers", index: "PK_Customers" }
    ] }));
    expect([...match.aToB]).toEqual([["relop-0", "x0"], ["relop-1", "x1"], ["relop-2", "x2"]]);
    expect(match.onlyInA.size + match.onlyInB.size).toBe(0);
    expect(match.edgesAToB.get("relop-2-relop-0")).toBe("x2-x0");
  });

  it("matches by object across siblings in another order, ignoring case", () => {
    const swapped = testPlan("s", { id: "s0", label: "Hash Match", children: [
      { id: "s1", label: "Clustered Index Scan", table: "customers", index: "pk_customers" },
      { id: "s2", label: "Clustered Index Scan", table: "orders", index: "pk_orders" }
    ] });
    expect(matchPlans(SCAN, swapped).aToB.get("relop-1")).toBe("s2");
  });

  it("pairs a changed operator and leaves the new ones only in B", () => {
    const match = matchPlans(SCAN, SEEK);
    // Hash Match → Nested Loops: the roots
    expect(match.aToB.get("relop-0")).toBe("relop-0");
    expect(match.aToB.get("relop-1")).toBe("relop-1");
    // The scan of Customers became a join of a seek and a lookup: the last child left on each side
    expect(match.aToB.get("relop-2")).toBe("relop-2");
    expect([...match.onlyInB]).toEqual(["relop-3", "relop-4"]);
    expect(match.onlyInA.size).toBe(0);
  });

  it("matches a scan that became a seek of the same table", () => {
    const a = testPlan("a", { id: "a0", label: "Join", children: [
      { id: "a1", label: "Clustered Index Scan", table: "Customers" },
      { id: "a2", label: "Clustered Index Scan", table: "Orders" },
      { id: "a3", label: "Sort" }
    ] });
    const b = testPlan("b", { id: "b0", label: "Join", children: [
      { id: "b1", label: "Index Seek", table: "Orders" },
      { id: "b2", label: "Clustered Index Scan", table: "Customers" },
      { id: "b3", label: "Filter" }
    ] });
    const match = matchPlans(a, b);
    expect(match.aToB.get("a1")).toBe("b2");
    expect(match.aToB.get("a2")).toBe("b1");
    expect(match.aToB.get("a3")).toBe("b3");
  });

  it("leaves several unrelated children unmatched", () => {
    const a = testPlan("a", { id: "a0", label: "Concat", children: [{ id: "a1", label: "Sort" }, { id: "a2", label: "Top" }] });
    const b = testPlan("b", { id: "b0", label: "Concat", children: [{ id: "b1", label: "Filter" }, { id: "b2", label: "Compute Scalar" }] });
    const match = matchPlans(a, b);
    expect([...match.onlyInA]).toEqual(["a1", "a2"]);
    expect([...match.onlyInB]).toEqual(["b1", "b2"]);
  });

  it("matches by the dialect's key first", () => {
    const a = testPlan("a", { id: "a0", label: "Concat", children: [{ id: "a1", label: "Sort" }, { id: "a2", label: "Sort" }] });
    const b = testPlan("b", { id: "b0", label: "Concat", children: [{ id: "b1", label: "Sort" }, { id: "b2", label: "Sort" }] });
    const crossed = matchPlans(a, b, (vertex) => ({ a1: "k2", a2: "k1", b1: "k1", b2: "k2" } as Record<string, string>)[vertex.id]);
    expect(crossed.aToB.get("a1")).toBe("b2");
    const failing = matchPlans(a, b, () => {
      throw new Error("broken");
    });
    expect(failing.aToB.get("a1")).toBe("b1");
  });
});

describe("diffs", () => {
  const metrics = compareMetrics();

  it("compares values by direction and threshold", () => {
    const elapsed = metrics.find((metric) => metric.propertyId === "actualElapsedMs")!;
    expect(compareValues(elapsed, "Elapsed", 900, 40)).toMatchObject({ delta: -860, verdict: "better", significant: true });
    expect(compareValues(elapsed, "Elapsed", 100, 120)).toMatchObject({ verdict: "worse", significant: false });
    expect(compareValues(elapsed, "Elapsed", 0.4, 0.9)).toMatchObject({ verdict: "worse", significant: false });
    expect(compareValues(elapsed, "Elapsed", 0, 10)).toMatchObject({ change: { factor: Infinity, direction: "more" }, significant: true });
    // A badge the same both ways round: 80 → 100 and 100 → 80 are both 1.25×
    expect(compareValues(elapsed, "Elapsed", 80, 100)).toMatchObject({ verdict: "worse", significant: true });
    expect(compareValues(elapsed, "Elapsed", 100, 80)).toMatchObject({ verdict: "better", significant: true });
    expect(compareValues(elapsed, "Elapsed", 5, undefined)).toMatchObject({ verdict: "same", significant: false });
    const rows = metrics.find((metric) => metric.propertyId === "actualRows")!;
    expect(compareValues(rows, "Rows", 500_000, 1000)).toMatchObject({ verdict: "neutral", significant: true });
  });

  it("lets a dialect add and replace metrics", () => {
    const merged = compareMetrics({ metrics: [{ propertyId: "actualRows", direction: "lowerIsBetter" }, { propertyId: "spills", direction: "lowerIsBetter" }] });
    expect(merged.find((metric) => metric.propertyId === "actualRows")?.direction).toBe("lowerIsBetter");
    expect(merged.some((metric) => metric.propertyId === "spills")).toBe(true);
  });

  it("marks an operator changed when its label or its kind changed", () => {
    const vertex = { id: "v", label: "Index Seek", kind: "seek" };
    expect(diffVertices(vertex, { ...vertex }, metrics).operatorChanged).toBe(false);
    expect(diffVertices(vertex, { ...vertex, kind: "scan" }, metrics).operatorChanged).toBe(true);
    expect(diffVertices(vertex, { ...vertex, label: "Index Scan" }, metrics).operatorChanged).toBe(true);
    expect(diffVertices(vertex, undefined, metrics).operatorChanged).toBe(false);
  });

  it("diffs matched operators and keeps one-sided ones", () => {
    const match = matchPlans(SCAN, SEEK);
    const { byA, byB } = diffPlans(SCAN, SEEK, match, metrics);
    const root = byA.get("relop-0")!;
    expect(root.operatorChanged).toBe(true);
    expect(root.metrics.map((metric) => [metric.propertyId, metric.verdict])).toEqual([["estimatedCost", "better"], ["actualElapsedMs", "better"]]);
    expect(byB.get("relop-0")).toBe(root);
    expect(byB.get("relop-3")?.aId).toBeUndefined();
    expect(byB.get("relop-3")?.metrics.find((metric) => metric.propertyId === "actualRows")?.b).toBe(1000);
  });

  it("takes a plan's totals from its document, its run and its root", () => {
    const withStatement: GraphDocument = {
      ...SCAN,
      properties: [{ id: "statement", label: "Statement", properties: [{ id: "cpuMs", label: "CPU time", value: 850, unit: "ms" }, { id: "note", label: "Note", value: "x" }] }]
    };
    expect(planTotals(withStatement, { durationMs: 950, rowCount: 10 })).toEqual([
      { id: "cpuMs", label: "CPU time", value: 850, unit: "ms" },
      { id: "durationMs", label: "Duration", value: 950, unit: "ms" },
      { id: "rowCount", label: "Rows returned", value: 10 },
      { id: "estimatedCost", label: "Estimated cost", value: 12 }
    ]);
    const deltas = diffTotals(planTotals(withStatement, { durationMs: 950 }), planTotals(SEEK, { durationMs: 45 }), metrics);
    expect(deltas.map((delta) => [delta.propertyId, delta.a, delta.b, delta.verdict])).toEqual([
      ["cpuMs", 850, undefined, "same"],
      ["durationMs", 950, 45, "better"],
      ["estimatedCost", 12, 3, "better"]
    ]);
  });
});

describe("decorateComparedPlan", () => {
  it("marks changed and one-sided operators", () => {
    const match = matchPlans(SCAN, SEEK);
    const { byA, byB } = diffPlans(SCAN, SEEK, match, compareMetrics());
    const decoratedB = decorateComparedPlan(SEEK, "B", "compare:b", byB, new Map(SCAN.vertices.map((vertex) => [vertex.id, vertex])));
    const decoratedA = decorateComparedPlan(SCAN, "A", "compare:a", byA, new Map(SEEK.vertices.map((vertex) => [vertex.id, vertex])));

    expect(decoratedB.id).toBe("compare:b");
    const rootB = decoratedB.vertices.find((vertex) => vertex.id === "relop-0")!;
    expect(rootB.style?.borderColor).toBe(COMPARE_COLORS.changed);
    expect(rootB.description).toBe(`was Hash Match · ${(22.5).toLocaleString()}× less actual elapsed`);
    expect(rootB.overlays?.[0]?.title).toContain(`Actual elapsed: 900 ms → 40 ms (${(22.5).toLocaleString()}× less)`);
    const seek = decoratedB.vertices.find((vertex) => vertex.id === "relop-3")!;
    expect(seek.overlays?.[0]?.label).toBe("Only in B");
    expect(seek.style?.borderColor).toBe(COMPARE_COLORS.only);
    const orders = decoratedA.vertices.find((vertex) => vertex.id === "relop-1")!;
    expect(orders).toBe(SCAN.vertices.find((vertex) => vertex.id === "relop-1"));
    // The source plans are left alone
    expect(SEEK.vertices.find((vertex) => vertex.id === "relop-0")?.overlays).toBeUndefined();
  });

  it("names the other kind when only the kind changed", () => {
    const a = { id: "graph-a", vertices: [{ id: "v", label: "Index Seek", kind: "seek" }], edges: [] } satisfies GraphDocument;
    const b = { id: "graph-b", vertices: [{ id: "v", label: "Index Seek", kind: "scan" }], edges: [] } satisfies GraphDocument;
    const { byB } = diffPlans(a, b, matchPlans(a, b), compareMetrics());
    const decorated = decorateComparedPlan(b, "B", "compare:b", byB, new Map(a.vertices.map((vertex) => [vertex.id, vertex])));
    expect(decorated.vertices[0]?.description).toBe("was seek");
  });

  it("measures a change the same both ways round", () => {
    expect(changeOf(900, 40)).toEqual({ factor: 22.5, direction: "less" });
    expect(changeOf(40, 900)).toEqual({ factor: 22.5, direction: "more" });
    expect(changeOf(0, 5)).toEqual({ factor: Infinity, direction: "more" });
    expect(changeOf(5, 0)).toEqual({ factor: Infinity, direction: "less" });
    expect(changeOf(5, 5)).toBeUndefined();
    expect(changeOf(-1, 1)).toBeUndefined();
  });

  it("formats changes", () => {
    expect(formatChange({ factor: 22.5, direction: "less" })).toBe(`${(22.5).toLocaleString()}× less`);
    expect(formatChange({ factor: 1.25, direction: "more" })).toBe(`${(1.25).toLocaleString()}× more`);
    expect(formatChange({ factor: 1234.4, direction: "more" })).toBe(`${(1234).toLocaleString()}× more`);
    expect(formatChange({ factor: Infinity, direction: "more" })).toBe("from 0");
    expect(formatChange({ factor: Infinity, direction: "less" })).toBe("to 0");
    expect(formatChange(undefined)).toBe("");
  });
});

function run(id: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "a.sql",
    engineId: "jdbc",
    connectionId: "conn-1",
    database: "sales",
    text: "select 1",
    intent: "plan.actual",
    startedAt: `2026-12-18T10:0${id.length}:00.000Z`,
    status: "completed",
    planCount: 1,
    plansKept: true,
    ...overrides
  };
}

describe("runs", () => {
  it("pairs statements and follows the other side when both runs have as many", () => {
    expect(initialStatements(3, 2, { statementA: 5, statementB: -1 })).toEqual({ statementA: 2, statementB: 0 });
    expect(pickStatement({ statementA: 0, statementB: 0 }, "A", 2, 3, 3)).toEqual({ statementA: 2, statementB: 2 });
    expect(pickStatement({ statementA: 0, statementB: 0 }, "B", 1, 3, 2)).toEqual({ statementA: 0, statementB: 1 });
  });

  it("finds the previous plan of the file, the same intent first", () => {
    const current = run("cccc", { intent: "plan.actual" });
    const entries = [
      current,
      run("bbb", { intent: "plan.estimated" }),
      run("aa", { intent: "plan.actual" }),
      run("z", { intent: "plan.actual", fileId: "other" }),
      run("y", { intent: "plan.actual", plansKept: false })
    ];
    expect(findPreviousPlanRun(entries, current)?.id).toBe("aa");
    expect(findPreviousPlanRun(entries.filter((entry) => entry.id !== "aa"), current)?.id).toBe("bbb");
    expect(findPreviousPlanRun([current], current)).toBeUndefined();
    expect(latestPlanRun(entries, { fileId: "file-1" })?.id).toBe("cccc");
  });

  it("warns when runs differ in connection, database, intent or engine", () => {
    expect(compareWarnings(run("a"), run("b"))).toEqual([]);
    expect(compareWarnings(run("a"), run("b", { database: "other" })).map((warning) => warning.id)).toEqual(["database"]);
    expect(compareWarnings(run("a"), run("b", { connectionId: "conn-2", intent: "plan.estimated", engineId: "pb" })).map((warning) => warning.id))
      .toEqual(["connection", "intent", "engine"]);
  });
});

describe("plansDiffer", () => {
  const same = { aId: "a", bId: "b", operatorChanged: false, metrics: [compareValues({ propertyId: "estimatedRows", direction: "neutral" }, "Rows", 10, 11)] };
  it("says whether two plans differ", () => {
    expect(plansDiffer([same], [])).toBe(false);
    expect(plansDiffer([same, { ...same, operatorChanged: true }], [])).toBe(true);
    expect(plansDiffer([{ aId: "a", operatorChanged: false, metrics: [] }], [])).toBe(true);
    expect(plansDiffer([{ ...same, metrics: [compareValues({ propertyId: "actualRows", direction: "lowerIsBetter", absoluteMinimum: 10 }, "Rows", 10, 5000)] }], [])).toBe(true);
    expect(plansDiffer([same], [compareValues({ propertyId: "cpuMs", direction: "lowerIsBetter", absoluteMinimum: 10 }, "CPU", 900, 40)])).toBe(true);
  });
});
