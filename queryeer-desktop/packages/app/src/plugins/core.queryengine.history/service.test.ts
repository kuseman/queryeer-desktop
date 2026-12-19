import { describe, expect, it, vi } from "vitest";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { testPlan } from "../core.queryengine/query-plan/test-plans";
import { QueryHistoryService } from "./service";

function entry(id: string): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "orders.sql",
    engineId: "jdbc",
    text: "select 1",
    intent: "plan.actual",
    startedAt: "2026-12-19T10:00:00.000Z",
    status: "completed",
    planCount: 1,
    plansKept: true
  };
}

const PLAN = { id: "artifact-0", capability: "plan", kind: "graph" as const, graph: testPlan("plan", { id: "r0", label: "Index Seek" }) };

describe("QueryHistoryService.getRun", () => {
  function service(plans: Record<string, unknown[] | null>) {
    const getQueryHistoryPlans = vi.fn(async (entryId: string) => plans[entryId] ?? null);
    return {
      getQueryHistoryPlans,
      service: new QueryHistoryService(() => ({ listQueryHistory: async () => [entry("a"), entry("b")], getQueryHistoryPlans }) as never)
    };
  }

  it("gives a run with its plan graphs only", async () => {
    const { service: history } = service({ a: [PLAN, { id: "text-0", capability: "plan", kind: "text", text: "plan" }] });
    expect(await history.getRun("a")).toEqual({ entry: entry("a"), plans: [PLAN] });
  });

  it("gives a run whose plans are no longer kept with none", async () => {
    const { service: history } = service({});
    expect(await history.getRun("b")).toEqual({ entry: entry("b"), plans: [] });
  });

  it("gives nothing for a run no longer in the history, without reading plans", async () => {
    const { service: history, getQueryHistoryPlans } = service({ gone: [PLAN] });
    expect(await history.getRun("gone")).toBeUndefined();
    expect(getQueryHistoryPlans).not.toHaveBeenCalled();
  });
});
