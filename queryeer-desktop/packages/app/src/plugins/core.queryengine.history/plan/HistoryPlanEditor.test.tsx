import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphDocument } from "@queryeer/api/graph";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { testPlan } from "../../core.queryengine/query-plan/test-plans";
import { QueryHistoryService } from "../service";

// The graph viewer draws with React Flow, which jsdom can't
vi.mock("../../core.graph/GraphViewer", () => ({
  GraphViewer: ({ graph }: { graph: GraphDocument }) => (
    <div data-graph={graph.id}>{graph.vertices.map((vertex) => vertex.label).join(", ")}</div>
  )
}));

const { HistoryPlanEditor } = await import("./HistoryPlanEditor");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ENTRY: QueryHistoryListEntry = {
  id: "entry-1",
  queryExecutionId: "exec-1",
  fileId: "file-1",
  fileName: "orders.sql",
  engineId: "jdbc",
  text: "select 1; select 2",
  intent: "plan.actual",
  startedAt: "2026-12-18T10:00:00.000Z",
  status: "completed",
  planCount: 2,
  plansKept: true
};

const PLANS = [
  testPlan("same-id", { id: "s0", label: "Clustered Index Scan", table: "Settings" }),
  testPlan("same-id", { id: "n0", label: "Nested Loops", children: [{ id: "n1", label: "Index Seek", table: "Customers" }] })
].map((graph, index) => ({ id: `artifact-${index}`, capability: "plan", kind: "graph" as const, graph }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(entries: QueryHistoryListEntry[]): Promise<void> {
  const service = new QueryHistoryService(() => ({
    listQueryHistory: async () => entries,
    getQueryHistoryPlans: async (entryId: string) => (entryId === ENTRY.id ? PLANS : null)
  }) as never);
  await act(async () => {
    root.render(<HistoryPlanEditor document={{ entryId: ENTRY.id }} service={service} />);
  });
}

describe("HistoryPlanEditor", () => {
  it("shows a run's plans a statement at a time", async () => {
    await render([ENTRY]);
    expect(container.querySelector(".qh-plan-header")?.textContent).toContain("orders.sql");
    const statements = [...container.querySelectorAll<HTMLButtonElement>(".graph-plan-list-item")];
    expect(statements.map((button) => button.textContent)).toEqual(["Statement 1", "Statement 2"]);
    expect(container.querySelector("[data-graph]")?.getAttribute("data-graph")).toBe("history-plan:entry-1:0");
    expect(container.querySelector("[data-graph]")?.textContent).toBe("Clustered Index Scan");

    await act(async () => statements[1]!.click());
    expect(container.querySelector("[data-graph]")?.getAttribute("data-graph")).toBe("history-plan:entry-1:1");
    expect(container.querySelector("[data-graph]")?.textContent).toBe("Nested Loops, Index Seek");
  });

  it("says when the run is gone", async () => {
    await render([]);
    expect(container.querySelector("[role=alert]")?.textContent).toContain("no longer in the query history");
  });
});
