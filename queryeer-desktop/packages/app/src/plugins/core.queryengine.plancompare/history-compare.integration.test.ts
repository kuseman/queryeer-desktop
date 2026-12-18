import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { GraphDocument } from "@queryeer/api/graph";
import type { ExecuteParams, GlobalQueryEventListener } from "../core.queryengine/QueryEngineService";
import { registerQueryPlanSupport, getQueryPlanCompareSupport } from "../core.queryengine/query-plan/plan-support";
import { testPlan } from "../core.queryengine/query-plan/test-plans";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

const { QueryHistoryStore } = await import("../../main/query-history/query-history-store");
const { startQueryHistoryRecorder } = await import("../core.queryengine.history/recorder");
const { QueryHistoryService } = await import("../core.queryengine.history/service");
const { registerPlanCompareCommands, COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID } = await import("./compare-commands");
const { planCompareDocumentOf } = await import("./compare-document");
const { PlanCompareSession } = await import("./compare-session");

const FILE = { fileId: "file-1", uri: "file:///c:/work/orders.sql", engineBinding: { engineId: "plans-engine", connectionId: "conn-1" } } as FileEntity;

/** The FORCESEEK question: a scan of Customers, then a seek and a key lookup. */
const SCAN_PLAN = testPlan("plan", { id: "relop-0", label: "Hash Match", estimatedCost: 12, actualElapsedMs: 900, children: [
  { id: "relop-1", label: "Clustered Index Scan", table: "Orders", actualRows: 1000 },
  { id: "relop-2", label: "Clustered Index Scan", table: "Customers", actualRows: 500_000 }
] });
const SEEK_PLAN = testPlan("plan", { id: "relop-0", label: "Nested Loops", estimatedCost: 3, actualElapsedMs: 40, children: [
  { id: "relop-1", label: "Clustered Index Scan", table: "Orders", actualRows: 1000 },
  { id: "relop-2", label: "Index Seek", table: "Customers", actualRows: 1000 }
] });

describe("query history and plan compare", () => {
  let historyDir: string;
  let emit: GlobalQueryEventListener = () => undefined;
  let planSupport: { dispose: () => void };

  beforeEach(() => {
    historyDir = mkdtempSync(join(tmpdir(), "queryeer-history-compare-"));
    // For the runs on conn-1 the engine says fewer actual rows is better (core counts them neutral)
    planSupport = registerQueryPlanSupport("plans-engine", {
      supportsQueryPlan: () => true,
      compare: (run) => (run.connectionId === "conn-1" ? { metrics: [{ propertyId: "actualRows", direction: "lowerIsBetter", absoluteMinimum: 10 }] } : undefined)
    });
  });

  afterEach(() => {
    planSupport.dispose();
    rmSync(historyDir, { recursive: true, force: true });
  });

  it("records two runs with plans, compares the latest with the one before and finds what changed", async () => {
    // The renderer's service talks to main's store, as over IPC
    const store = new QueryHistoryStore({ historyDir });
    const service = new QueryHistoryService(() => ({
      appendQueryHistory: async (params) => {
        await store.append(params.entry, params.plans);
        return { accepted: true };
      },
      listQueryHistory: () => store.list(),
      getQueryHistoryPlans: (entryId) => store.getPlans(entryId),
      removeQueryHistory: async (entryIds) => {
        await store.remove(entryIds);
        return { removed: true };
      },
      clearQueryHistory: async () => {
        await store.clear();
        return { cleared: true };
      },
      configureQueryHistory: async (limits) => {
        await store.configure(limits);
        return { applied: true };
      }
    }));
    const appended: Promise<void>[] = [];
    startQueryHistoryRecorder({
      onQueryEvent: (listener) => {
        emit = listener;
        return () => undefined;
      },
      getFile: (fileId) => (fileId === FILE.fileId ? FILE : undefined),
      isEnabled: () => true,
      append: (params) => {
        const done = service.append(params);
        appended.push(done);
        return done;
      }
    });

    const runQuery = async (queryExecutionId: string, text: string, plan: GraphDocument, durationMs: number) => {
      const context: ExecuteParams = { fileId: FILE.fileId, engineId: "plans-engine", text, options: { intent: "plan.actual" } };
      emit({ method: "query.started", params: { queryExecutionId } }, context);
      emit({ method: "queryengine.completed", params: {
        queryExecutionId,
        metrics: { durationMs, rowCount: 1000 },
        artifacts: [{ id: "plan-1", capability: "plan", kind: "graph", graph: plan }]
      } }, context);
      await Promise.all(appended);
    };
    await runQuery("exec-1", "select * from orders o join customers c on c.id = o.customer_id", SCAN_PLAN, 950);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runQuery("exec-2", "select * from orders o join customers c with (forceseek) on c.id = o.customer_id", SEEK_PLAN, 45);

    // Compare with Previous Plan opens the pair
    const openFile = vi.fn(async (_uri: string, _hint: { persistentViewState: Record<string, unknown> }) => ({}) as FileEntity);
    const commands = new Map<string, () => Promise<void>>();
    registerPlanCompareCommands({
      commands: { registerCommand: (command: { id: string; handler: () => Promise<void> }) => {
        commands.set(command.id, command.handler);
        return { dispose: () => undefined };
      } },
      layout: { registerToolbarAction: () => ({ dispose: () => undefined }) },
      fileMediator: { getActiveFileId: () => FILE.fileId, openFile },
      files: { getFile: (fileId: string) => (fileId === FILE.fileId ? FILE : undefined) },
      notifications: { notify: vi.fn() }
    } as never, {
      list: () => service.list(),
      getPlans: (entryId) => service.getPlans(entryId),
      subscribe: (listener) => service.subscribe(listener),
      open: async () => undefined,
      registerToolbarAction: () => ({ dispose: () => undefined })
    });
    await commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)!();

    expect(openFile).toHaveBeenCalledTimes(1);
    const document = planCompareDocumentOf({ persistentViewState: openFile.mock.calls[0]![1].persistentViewState });
    const entries = await service.list();
    expect(document).toMatchObject({ entryA: entries[1]!.id, entryB: entries[0]!.id });
    expect(entries.map((entry) => entry.text.includes("forceseek"))).toEqual([true, false]);

    // The tab reads both runs back from the store and compares them
    const session = new PlanCompareSession("tab", document!, { service, compareSupport: getQueryPlanCompareSupport, persist: () => undefined });
    await session.load();
    const comparison = session.getComparison()!;
    expect(session.getState()).toMatchObject({ status: "ready", warnings: [] });
    expect(comparison.match.aToB.get("relop-2")).toBe("relop-2");
    const customers = comparison.diffsB.get("relop-2")!;
    expect(customers.operatorChanged).toBe(true);
    // The dialect's metric: fewer actual rows is better
    expect(customers.metrics.find((metric) => metric.propertyId === "actualRows")).toMatchObject({ a: 500_000, b: 1000, verdict: "better", significant: true });
    expect(comparison.totals.find((total) => total.propertyId === "durationMs")).toMatchObject({ a: 950, b: 45, verdict: "better" });
    expect(comparison.graphB.vertices.find((vertex) => vertex.id === "relop-2")?.description).toContain("was Clustered Index Scan");
  });
});
