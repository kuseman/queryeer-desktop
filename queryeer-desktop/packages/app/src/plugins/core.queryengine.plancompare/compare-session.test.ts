import { describe, expect, it, vi } from "vitest";
import type { GraphDocument } from "@queryeer/api/graph";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import { QueryHistoryService } from "../core.queryengine.history/service";
import { testPlan } from "../core.queryengine/query-plan/test-plans";
import { pairPropertyRows } from "./compare-properties";
import { planCompareDocumentOf, planCompareTitle, planCompareUri, PLAN_COMPARE_STATE_KEY, type PlanCompareDocument } from "./compare-document";
import { PlanCompareSession, type PlanCompareSessionDeps } from "./compare-session";
import { getQueryPlanInteractionStore } from "../core.queryengine/query-plan/interaction-store";

function run(id: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "orders.sql",
    engineId: "jdbc",
    connectionId: "conn-1",
    database: "sales",
    text: "select 1",
    intent: "plan.actual",
    startedAt: "2026-12-18T10:00:00.000Z",
    durationMs: 900,
    rowCount: 10,
    status: "completed",
    planCount: 1,
    plansKept: true,
    ...overrides
  };
}

function artifact(graph: GraphDocument): QueryOutputArtifact {
  return { id: graph.id, capability: "plan", kind: "graph", graph };
}

const PLAN_A = testPlan("a", { id: "a0", label: "Hash Match", estimatedCost: 10, children: [{ id: "a1", label: "Clustered Index Scan", table: "Customers", actualRows: 50_000 }] });
const PLAN_B = testPlan("b", { id: "b0", label: "Nested Loops", estimatedCost: 2, children: [{ id: "b1", label: "Index Seek", table: "Customers", actualRows: 10 }] });

function setup(options: { entries?: QueryHistoryListEntry[]; plans?: Record<string, QueryOutputArtifact[] | null>; document?: Partial<PlanCompareDocument> } = {}) {
  const persisted: PlanCompareDocument[] = [];
  const deps: PlanCompareSessionDeps = {
    service: new QueryHistoryService(() => ({
      listQueryHistory: async () => options.entries ?? [run("a"), run("b", { startedAt: "2026-12-18T10:05:00.000Z", durationMs: 40 })],
      getQueryHistoryPlans: async (entryId: string) => (options.plans ?? { a: [artifact(PLAN_A)], b: [artifact(PLAN_B)] })[entryId] ?? null
    }) as never),
    compareSupport: vi.fn(() => undefined),
    persist: (document) => persisted.push(document)
  };
  const session = new PlanCompareSession("tab-1", { entryA: "a", entryB: "b", statementA: 0, statementB: 0, ...options.document }, deps);
  return { session, persisted, deps };
}

describe("PlanCompareSession", () => {
  it("loads both runs and compares their plans", async () => {
    const { session, persisted } = setup();
    await session.load();

    const state = session.getState();
    expect(state.status).toBe("ready");
    const comparison = session.getComparison()!;
    expect(comparison.match.aToB.get("a1")).toBe("b1");
    expect(comparison.graphA.id).toBe("plan-compare:tab-1:A:0");
    expect(comparison.totals.find((total) => total.propertyId === "durationMs")).toMatchObject({ a: 900, b: 40, verdict: "better" });
    expect(session.getComparison()).toBe(comparison);
    // The title is learned and kept with the tab
    expect(persisted.at(-1)?.title).toContain("Compare orders.sql");
  });

  it("says when a run or its plans are gone", async () => {
    const gone = setup({ entries: [run("a")] });
    await gone.session.load();
    expect(gone.session.getState()).toMatchObject({ status: "error", message: expect.stringContaining("no longer in the query history") });

    const trimmed = setup({ plans: { a: [artifact(PLAN_A)], b: null } });
    await trimmed.session.load();
    expect(trimmed.session.getState()).toMatchObject({ status: "error", message: expect.stringContaining("no longer kept") });
  });

  it("picks statements, keeps them with the tab and compares again", async () => {
    const { session, persisted } = setup({
      entries: [run("a", { planCount: 2 }), run("b", { planCount: 2 })],
      plans: { a: [artifact(PLAN_A), artifact(PLAN_B)], b: [artifact(PLAN_B), artifact(PLAN_A)] },
      document: { statementA: 1, statementB: 7 }
    });
    await session.load();
    expect(session.getState()).toMatchObject({ statementA: 1, statementB: 1 });

    const first = session.getComparison();
    session.select({ side: "A", vertexId: "b0" });
    session.pickStatement("A", 0);
    // A statement opens with its root selected, in A and as its match in B
    expect(session.getState()).toMatchObject({ statementA: 0, statementB: 0, selection: { side: "A", vertexId: "a0" } });
    expect(getQueryPlanInteractionStore().get("plan-compare:tab-1:B:0").selection?.entityId).toBe("b0");
    expect(persisted.at(-1)).toMatchObject({ statementA: 0, statementB: 0 });
    expect(session.getComparison()).not.toBe(first);
    // With several plans a run's duration and rows are not one plan's
    expect(session.getComparison()!.totals.some((total) => total.propertyId === "durationMs")).toBe(false);
  });

  it("opens a new tab on the first statement whose plans differ, and keeps it", async () => {
    const unchanged = testPlan("same", { id: "s0", label: "Clustered Index Scan", table: "Settings", estimatedCost: 1 });
    const twoStatements = (second: GraphDocument) => setup({
      entries: [run("a", { planCount: 2 }), run("b", { planCount: 2 })],
      plans: { a: [artifact(unchanged), artifact(PLAN_A)], b: [artifact(unchanged), artifact(second)] },
      document: { statementA: undefined, statementB: undefined }
    });

    const { session, persisted } = twoStatements(PLAN_B);
    await session.load();
    expect(session.getState()).toMatchObject({ statementA: 1, statementB: 1 });
    expect(persisted.at(-1)).toMatchObject({ statementA: 1, statementB: 1 });

    // Nothing differs: the first statement
    const same = twoStatements(PLAN_A);
    await same.session.load();
    expect(same.session.getState()).toMatchObject({ statementA: 0, statementB: 0 });

    // A statement chosen before, e.g. a restored tab, stays
    const restored = setup({
      entries: [run("a", { planCount: 2 }), run("b", { planCount: 2 })],
      plans: { a: [artifact(unchanged), artifact(PLAN_A)], b: [artifact(unchanged), artifact(PLAN_B)] },
      document: { statementA: 0, statementB: 0 }
    });
    await restored.session.load();
    expect(restored.session.getState()).toMatchObject({ statementA: 0, statementB: 0 });
  });

  it("swaps the runs and keeps it with the tab", async () => {
    const { session, persisted } = setup();
    await session.load();
    expect(session.getComparison()!.match.aToB.get("a1")).toBe("b1");

    session.swap();
    const state = session.getState();
    expect(state).toMatchObject({ status: "ready", a: { id: "b" }, b: { id: "a" }, selection: { side: "A", vertexId: "b0" } });
    expect(session.getComparison()!.match.aToB.get("b1")).toBe("a1");
    // B ran faster: swapped, the change is the other way round
    expect(session.getComparison()!.totals.find((total) => total.propertyId === "durationMs")).toMatchObject({ a: 40, b: 900, verdict: "worse" });
    expect(persisted.at(-1)).toMatchObject({ entryA: "b", entryB: "a" });
  });

  it("uses the dialect's compare support of the runs", async () => {
    const { session, deps } = setup();
    await session.load();
    session.getComparison();
    expect(deps.compareSupport).toHaveBeenCalledWith({ engineId: "jdbc", connectionId: "conn-1" });
  });

  it("tells its listeners about selections", async () => {
    const { session } = setup();
    await session.load();
    const listener = vi.fn();
    session.subscribe(listener);
    session.select({ side: "B", vertexId: "b1" });
    session.select({ side: "B", vertexId: "b1" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("takes a viewer's report of the linked selection as no new selection", async () => {
    const lookup = testPlan("b", { id: "b0", label: "Nested Loops", children: [
      { id: "b1", label: "Index Seek", table: "Customers" },
      { id: "b2", label: "Key Lookup", table: "Orders" }
    ] });
    const { session } = setup({ plans: { a: [artifact(PLAN_A)], b: [artifact(lookup)] } });
    await session.load();
    const selection = () => (session.getState() as { selection: unknown }).selection;

    session.reportSelection("A", "a1");
    // B shows a1's match and reports it: A's selection stays
    session.reportSelection("B", "b1");
    expect(selection()).toEqual({ side: "A", vertexId: "a1" });

    // A vertex of B's own: A empties, which is not a deselect
    session.reportSelection("B", "b2");
    session.reportSelection("A", null);
    expect(selection()).toEqual({ side: "B", vertexId: "b2" });

    // Deselecting a shown match deselects the pair
    session.reportSelection("B", "b1");
    session.reportSelection("A", "a1");
    session.reportSelection("A", null);
    expect(selection()).toBeNull();
    session.reportSelection("A", "a1");
    session.reportSelection("B", null);
    expect(selection()).toBeNull();
  });
});

describe("compare document", () => {
  it("reads the reference kept with the tab", () => {
    expect(planCompareDocumentOf({ persistentViewState: { [PLAN_COMPARE_STATE_KEY]: { entryA: "a", entryB: "b" } } })).toEqual({ entryA: "a", entryB: "b" });
    expect(planCompareDocumentOf({ persistentViewState: {} })).toBeUndefined();
    expect(planCompareUri("a/1", "b")).toBe("plancompare://compare/a%2F1/b");
  });

  it("titles a comparison by its runs", () => {
    expect(planCompareTitle(run("a"), run("b", { fileName: "other.sql" }))).toMatch(/^Compare orders\.sql .+ ↔ other\.sql .+$/);
  });
});

describe("pairPropertyRows", () => {
  it("lines up both vertices' properties and marks the changes", () => {
    const rows = pairPropertyRows(PLAN_A.vertices[1], PLAN_B.vertices[1]);
    expect(rows.map((row) => [row.group, row.label, row.a, row.b, row.changed])).toEqual([
      ["Object", "Table", "Customers", "Customers", false],
      ["Runtime", "Actual rows", 50_000, 10, true]
    ]);
    expect(rows[1]?.change).toEqual({ factor: 5000, direction: "less" });
    expect(pairPropertyRows(undefined, PLAN_B.vertices[1]).map((row) => row.a)).toEqual([undefined, undefined]);
  });
});
