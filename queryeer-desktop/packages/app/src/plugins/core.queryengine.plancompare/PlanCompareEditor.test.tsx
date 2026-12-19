import React, { act, useEffect, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphDocument, GraphEntity } from "@queryeer/api/graph";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { QueryHistoryService } from "../core.queryengine.history/service";
import { testPlan } from "../core.queryengine/query-plan/test-plans";

type StubProps = {
  graph: GraphDocument;
  interactionStore: {
    get: (id: string) => { selection: { entityId: string } | null };
    subscribe: (listener: () => void) => () => void;
    select: (id: string, selection: { type: "vertex"; entityId: string }) => void;
  };
  onSelectionChanged: (entity: GraphEntity | null) => void;
};

// The graph viewer draws with React Flow, which jsdom can't. A stand-in selects like it: a click goes to the interaction
// store, and an effect reports the selection whenever it or the callback changes
vi.mock("../core.graph/GraphViewer", () => ({
  GraphViewer: ({ graph, interactionStore, onSelectionChanged }: StubProps) => {
    const selected = useSyncExternalStore((listener) => interactionStore.subscribe(listener), () => interactionStore.get(graph.id).selection?.entityId ?? "");
    useEffect(() => {
      const vertex = graph.vertices.find((candidate) => candidate.id === selected);
      onSelectionChanged(vertex ? { type: "vertex", entity: vertex } : null);
    }, [graph, onSelectionChanged, selected]);
    return (
      <div data-graph={graph.id} data-selected={selected}>
        {graph.vertices.map((vertex) => (
          <button key={vertex.id} type="button" data-vertex={vertex.id} onClick={() => interactionStore.select(graph.id, { type: "vertex", entityId: vertex.id })}>
            {[vertex.label, vertex.description, vertex.style?.borderColor].filter(Boolean).join(" | ")}
          </button>
        ))}
      </div>
    );
  }
}));

const { PlanCompareEditor } = await import("./PlanCompareEditor");
const { PlanCompareSidebar } = await import("./PlanCompareSidebar");
const { planCompareSessionFor, disposePlanCompareSession } = await import("./compare-session");
const { getQueryPlanInteractionStore } = await import("../core.queryengine/query-plan/interaction-store");

void React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function run(id: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "orders.sql",
    engineId: "jdbc",
    connectionId: "conn-1",
    connectionName: "Prod",
    database: "sales",
    text: "select 1",
    intent: "plan.actual",
    startedAt: "2026-12-18T10:00:00.000Z",
    durationMs: 900,
    status: "completed",
    planCount: 1,
    plansKept: true,
    ...overrides
  };
}

const PLAN_A = testPlan("a", { id: "a0", label: "Hash Match", estimatedCost: 10, children: [{ id: "a1", label: "Clustered Index Scan", table: "Customers", actualRows: 50_000 }] });
const PLAN_B = testPlan("b", { id: "b0", label: "Nested Loops", estimatedCost: 2, children: [
  { id: "b1", label: "Index Seek", table: "Customers", actualRows: 10 },
  { id: "b2", label: "Key Lookup", table: "Orders" }
] });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  getQueryPlanInteractionStore().clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  disposePlanCompareSession("tab-1");
});

function sessionWith(entries: QueryHistoryListEntry[]) {
  return planCompareSessionFor("tab-1", { entryA: "a", entryB: "b", statementA: 0, statementB: 0 }, {
    service: new QueryHistoryService(() => ({
      listQueryHistory: async () => entries,
      getQueryHistoryPlans: async (entryId: string) => {
        const graph = entryId === "a" ? PLAN_A : entryId === "b" ? PLAN_B : undefined;
        return graph ? [{ id: graph.id, capability: "plan", kind: "graph", graph }] : null;
      }
    }) as never),
    compareSupport: () => undefined,
    persist: () => undefined
  });
}

async function renderBoth(entries: QueryHistoryListEntry[]): Promise<void> {
  const session = sessionWith(entries);
  await act(async () => {
    root.render(
      <>
        <PlanCompareEditor session={session} />
        <PlanCompareSidebar getActiveFileId={() => "tab-1"} onActiveFileChanged={() => () => undefined} />
      </>
    );
  });
  await act(async () => {
    await session.load();
  });
}

function vertexButton(graphSide: "A" | "B", vertexId: string): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>(`[data-graph="plan-compare:tab-1:${graphSide}:0"] [data-vertex="${vertexId}"]`)!;
}

describe("PlanCompareEditor", () => {
  it("shows both plans with their changes and the totals", async () => {
    await renderBoth([run("a"), run("b", { startedAt: "2026-12-18T10:05:00.000Z", durationMs: 40 })]);

    expect(vertexButton("B", "b0").textContent).toContain("was Hash Match");
    expect(vertexButton("B", "b2").textContent).toContain("#94a3b8");
    expect(vertexButton("A", "a1").textContent).toContain("→ Index Seek");
    const totals = container.querySelector(".pc-totals")!.textContent!;
    expect(totals).toContain("Duration");
    expect(totals).toContain(`${(22.5).toLocaleString()}× less`);
  });

  it("selects the match on the other side and shows the pair's properties", async () => {
    await renderBoth([run("a"), run("b")]);
    // It opens with the roots selected
    expect(container.querySelector('[data-graph="plan-compare:tab-1:A:0"]')?.getAttribute("data-selected")).toBe("a0");
    expect(container.querySelector('[data-graph="plan-compare:tab-1:B:0"]')?.getAttribute("data-selected")).toBe("b0");
    expect(container.querySelector(".pc-sidebar .pc-pair-title")?.textContent).toBe("Hash Match ↔ Nested Loops");

    await act(async () => {
      vertexButton("A", "a1").click();
    });
    expect(container.querySelector('[data-graph="plan-compare:tab-1:B:0"]')?.getAttribute("data-selected")).toBe("b1");
    const sidebar = container.querySelector(".pc-sidebar")!;
    expect(sidebar.querySelector(".pc-pair-title")?.textContent).toBe("Clustered Index Scan ↔ Index Seek");
    const changed = [...sidebar.querySelectorAll("tr.pc-changed")].map((row) => row.textContent);
    expect(changed).toEqual([`Actual rows${(50_000).toLocaleString()}10${(5000).toLocaleString()}× less`]);

    await act(async () => {
      vertexButton("B", "b2").click();
    });
    expect(sidebar.querySelector(".pc-pair-title")?.textContent).toBe("Only in B ↔ Key Lookup");
    expect(container.querySelector('[data-graph="plan-compare:tab-1:A:0"]')?.getAttribute("data-selected")).toBe("");
    expect(container.querySelector('[data-graph="plan-compare:tab-1:B:0"]')?.getAttribute("data-selected")).toBe("b2");

    // And back: a click in B selects its match in A
    await act(async () => {
      vertexButton("B", "b0").click();
    });
    expect(container.querySelector('[data-graph="plan-compare:tab-1:A:0"]')?.getAttribute("data-selected")).toBe("a0");
    expect(sidebar.querySelector(".pc-pair-title")?.textContent).toBe("Hash Match ↔ Nested Loops");
  });

  it("swaps A and B", async () => {
    await renderBoth([run("a"), run("b", { startedAt: "2026-12-18T10:05:00.000Z", durationMs: 40 })]);
    const duration = () => [...container.querySelectorAll(".pc-totals tr")].find((row) => row.textContent?.startsWith("Duration"))!.lastElementChild!;
    expect(duration().textContent).toBe(`${(22.5).toLocaleString()}× less`);
    expect(duration().className).toContain("pc-verdict-better");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Swap A and B"]')!.click();
    });
    expect(container.querySelector('[data-graph="plan-compare:tab-1:A:0"] [data-vertex="b0"]')).not.toBeNull();
    expect(container.querySelector('[data-graph="plan-compare:tab-1:B:0"] [data-vertex="a0"]')).not.toBeNull();
    expect(container.querySelector(".pc-sidebar .pc-pair-title")?.textContent).toBe("Nested Loops ↔ Hash Match");
    // The same change, the other way round
    expect(duration().textContent).toBe(`${(22.5).toLocaleString()}× more`);
    expect(duration().className).toContain("pc-verdict-worse");
  });

  it("warns when the runs aren't alike", async () => {
    await renderBoth([run("a"), run("b", { database: "archive", intent: "plan.estimated" })]);
    expect(container.querySelector(".pc-warnings")?.textContent).toContain("different databases");
    expect(container.querySelector(".pc-sidebar-warnings")?.textContent).toContain("estimated");
  });

  it("says when a run is gone", async () => {
    await renderBoth([run("a")]);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("no longer in the query history");
  });
});
