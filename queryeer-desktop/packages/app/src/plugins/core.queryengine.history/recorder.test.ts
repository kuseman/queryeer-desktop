import { describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryHistoryAppendParams } from "@queryeer/api/shell/QueryHistory.js";
import type { ExecuteParams, GlobalQueryEventListener } from "../core.queryengine/QueryEngineService";
import { startQueryHistoryRecorder, type QueryHistoryRecorderDeps } from "./recorder";

const FILE = {
  fileId: "file-1",
  uri: "file:///c:/work/slow%20query.sql",
  engineBinding: { engineId: "jdbc", connectionId: "conn-binding" }
} as FileEntity;

function setup(overrides: Partial<QueryHistoryRecorderDeps> = {}) {
  let emit: GlobalQueryEventListener = () => undefined;
  const appended: QueryHistoryAppendParams[] = [];
  let clock = 1_000;
  let ids = 0;
  const stop = startQueryHistoryRecorder({
    onQueryEvent: (listener) => {
      emit = listener;
      return () => {
        emit = () => undefined;
      };
    },
    getFile: (fileId) => (fileId === FILE.fileId ? FILE : undefined),
    isEnabled: () => true,
    append: async (params) => {
      appended.push(params);
    },
    now: () => clock,
    newId: () => `entry-${++ids}`,
    ...overrides
  });
  const start = (context: Partial<ExecuteParams> = {}, queryExecutionId = "exec-1") => {
    emit({ method: "query.started", params: { queryExecutionId } }, { fileId: FILE.fileId, text: "select 1", engineId: "jdbc", ...context });
  };
  return {
    appended,
    stop,
    start,
    emit: (method: string, params: Record<string, unknown>) => emit({ method, params }),
    advance: (ms: number) => {
      clock += ms;
    }
  };
}

describe("query history recorder", () => {
  it("records a completed run with its metrics", async () => {
    const recorder = setup();
    recorder.start({ engineState: { connectionId: "conn-1", database: "sales" } });
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1", metrics: { durationMs: 42, rowCount: 7 } });
    await Promise.resolve();

    expect(recorder.appended).toEqual([{
      entry: {
        id: "entry-1",
        queryExecutionId: "exec-1",
        fileId: "file-1",
        fileUri: FILE.uri,
        fileName: "slow query.sql",
        engineId: "jdbc",
        connectionId: "conn-1",
        database: "sales",
        text: "select 1",
        intent: "query",
        startedAt: new Date(1_000).toISOString(),
        durationMs: 42,
        rowCount: 7,
        status: "completed",
        planCount: 0
      }
    }]);
  });

  it("counts each result set's rows and columns", () => {
    const recorder = setup();
    recorder.start();
    recorder.emit("queryengine.chunkStart", { queryExecutionId: "exec-1", resultSetIndex: 0, schema: { columns: [{ name: "a" }, { name: "b" }] } });
    recorder.emit("queryengine.chunkRows", { queryExecutionId: "exec-1", resultSetIndex: 0, rows: [[1, 2], [3, 4]] });
    recorder.emit("queryengine.chunkRows", { queryExecutionId: "exec-1", resultSetIndex: 0, rows: [[5, 6]] });
    recorder.emit("queryengine.chunkStart", { queryExecutionId: "exec-1", resultSetIndex: 2, schema: { columns: [{ name: "c" }] } });
    recorder.emit("queryengine.chunkRows", { queryExecutionId: "exec-1", resultSetIndex: 2, rows: [] });
    // Rows of another run, and of a result set that never started, don't count
    recorder.emit("queryengine.chunkRows", { queryExecutionId: "exec-2", resultSetIndex: 0, rows: [[9]] });
    recorder.emit("queryengine.chunkRows", { queryExecutionId: "exec-1", resultSetIndex: 1, rows: [[9]] });
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });

    expect(recorder.appended[0]!.entry.resultSets).toEqual([{ rowCount: 3, columnCount: 2 }, { rowCount: 0, columnCount: 1 }]);
  });

  it("keeps a run's plans and its intent", () => {
    const recorder = setup();
    recorder.start({ options: { intent: "plan.actual" } });
    recorder.emit("queryengine.completed", {
      queryExecutionId: "exec-1",
      artifacts: [
        { id: "p1", capability: "plan", kind: "graph", graph: { id: "p1", vertices: [], edges: [] } },
        { id: "other", capability: "lineage", kind: "graph", graph: { id: "other", vertices: [], edges: [] } }
      ]
    });

    const [recorded] = recorder.appended;
    expect(recorded?.entry.intent).toBe("plan.actual");
    expect(recorded?.entry.planCount).toBe(1);
    expect(recorded?.plans?.map((plan) => plan.id)).toEqual(["p1"]);
  });

  it("takes the connection name and database from the first result set", () => {
    const recorder = setup();
    recorder.start({ engineState: { database: "master" } });
    recorder.emit("queryengine.chunkStart", { queryExecutionId: "exec-1", resultSetIndex: 0, schema: { columns: [], metadata: { Connection: "Prod", Database: "orders" } } });
    recorder.emit("queryengine.chunkStart", { queryExecutionId: "exec-1", resultSetIndex: 1, schema: { columns: [], metadata: { Connection: "Other", Database: "other" } } });
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });

    const entry = recorder.appended[0]?.entry;
    expect(entry?.connectionId).toBe("conn-binding");
    expect(entry?.connectionName).toBe("Prod");
    expect(entry?.database).toBe("orders");
  });

  it("measures the duration itself when the engine doesn't", () => {
    const recorder = setup();
    recorder.start();
    recorder.advance(250);
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });
    expect(recorder.appended[0]?.entry.durationMs).toBe(250);
  });

  it("records failures with their message, and cancels without one", () => {
    const recorder = setup();
    recorder.start({}, "exec-1");
    recorder.start({}, "exec-2");
    recorder.emit("queryengine.failed", { queryExecutionId: "exec-1", error: { code: "QUERY_ERROR", message: "Invalid object name 'x'" } });
    recorder.emit("queryengine.failed", { queryExecutionId: "exec-2", error: { code: "CANCELLED", message: "Execution cancelled by client" } });

    expect(recorder.appended.map(({ entry }) => [entry.status, entry.error])).toEqual([
      ["failed", "Invalid object name 'x'"],
      ["cancelled", undefined]
    ]);
  });

  it("leaves out standalone, scheduled and file-less runs, and runs while turned off", () => {
    let enabled = true;
    const recorder = setup({ isEnabled: () => enabled });
    recorder.start({ standalone: true }, "standalone");
    recorder.start({ scheduled: true }, "scheduled");
    recorder.start({ fileId: "collect-run" }, "collect");
    enabled = false;
    recorder.start({}, "disabled");
    for (const id of ["standalone", "scheduled", "collect", "disabled"]) {
      recorder.emit("queryengine.completed", { queryExecutionId: id });
    }
    expect(recorder.appended).toEqual([]);
  });

  it("records a run once, and nothing after it stops", () => {
    const recorder = setup();
    recorder.start();
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });
    recorder.stop();
    recorder.start({}, "exec-2");
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-2" });
    expect(recorder.appended).toHaveLength(1);
  });

  it("logs a failed append", async () => {
    const logError = vi.fn();
    const recorder = setup({ append: () => Promise.reject(new Error("disk full")), logError });
    recorder.start();
    recorder.emit("queryengine.completed", { queryExecutionId: "exec-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logError).toHaveBeenCalledWith("[queryhistory] Failed to record a run", expect.any(Error));
  });
});
