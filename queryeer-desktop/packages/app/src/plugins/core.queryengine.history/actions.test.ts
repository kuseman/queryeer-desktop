import { describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { HISTORY_PLAN_MIME_TYPE, historyPlanDocumentOf, historyPlanUri } from "./plan/plan-document";
import { createQueryHistoryActions } from "./actions";
import { QueryHistoryService } from "./service";

const ENTRY: QueryHistoryListEntry = {
  id: "entry-1",
  queryExecutionId: "exec-1",
  fileId: "file-1",
  fileName: "orders.sql",
  engineId: "test-engine",
  connectionId: "conn-1",
  text: "select 1",
  intent: "plan.actual",
  startedAt: "2026-12-18T11:00:00.000Z",
  status: "completed",
  planCount: 2,
  plansKept: true
};

function setup(openFiles: FileEntity[] = []) {
  let created = 0;
  const fileMediator = {
    createUntitledFile: vi.fn(async () => ({ fileId: `new-${++created}` }) as FileEntity),
    openFile: vi.fn(async (_uri: string, _hint?: { mimeType: string; persistentViewState: Record<string, unknown> }) => ({}) as FileEntity),
    setActiveFileId: vi.fn(),
    bindEngine: vi.fn(async () => undefined)
  };
  const backend = {
    appendQueryHistory: vi.fn(),
    listQueryHistory: vi.fn(),
    getQueryHistoryPlans: vi.fn(async (entryId: string) => (entryId === ENTRY.id
      ? [1, 2].map((index) => ({ id: `p${index}`, capability: "plan", kind: "graph" as const, graph: { id: `g${index}`, vertices: [], edges: [] } }))
      : null)),
    removeQueryHistory: vi.fn(async () => ({ removed: true })),
    clearQueryHistory: vi.fn()
  };
  const actions = createQueryHistoryActions(
    {
      fileMediator: fileMediator as never,
      files: { getFile: (fileId: string) => openFiles.find((file) => file.fileId === fileId), listFiles: () => openFiles } as never
    },
    new QueryHistoryService(() => backend as never)
  );
  return { actions, fileMediator, backend };
}

vi.mock("../core.queryengine/engine-registration", () => ({
  getRegisteredQueryExecutableEngines: () => [{ engineId: "test-engine", mimeTypes: ["application/x-test-sql"] }]
}));

describe("query history actions", () => {
  it("goes to the run's file: its tab while open, found by path after a restart, else the saved file opened", async () => {
    const open = setup([{ fileId: "file-1", uri: "file:///c:/work/orders.sql" } as FileEntity]);
    await open.actions.goToFile(ENTRY);
    expect(open.fileMediator.setActiveFileId).toHaveBeenCalledWith("file-1");

    const saved = { ...ENTRY, fileId: "file-from-before", fileUri: "file:///c:/work/orders.sql" };
    await open.actions.goToFile(saved);
    expect(open.fileMediator.setActiveFileId).toHaveBeenLastCalledWith("file-1");
    expect(open.fileMediator.openFile).not.toHaveBeenCalled();

    const closed = setup();
    expect(closed.actions.canGoToFile(saved)).toBe(true);
    await closed.actions.goToFile(saved);
    expect(closed.fileMediator.openFile).toHaveBeenCalledWith("file:///c:/work/orders.sql");

    // Never saved, and closed
    expect(closed.actions.canGoToFile(ENTRY)).toBe(false);
    await expect(closed.actions.goToFile(ENTRY)).rejects.toThrow("never saved");
  });

  it("opens a run's SQL like its file while the file is open", async () => {
    const { actions, fileMediator } = setup([{ fileId: "file-1" } as FileEntity]);
    await actions.openInNewTab(ENTRY);
    expect(fileMediator.createUntitledFile).toHaveBeenCalledWith({ cloneFromFileId: "file-1", initialContent: "select 1" });
    expect(fileMediator.bindEngine).not.toHaveBeenCalled();
  });

  it("opens a run's SQL like its saved file when it is open again after a restart", async () => {
    const { actions, fileMediator } = setup([{ fileId: "file-now", uri: "file:///c:/work/orders.sql" } as FileEntity]);
    await actions.openInNewTab({ ...ENTRY, fileId: "file-before", fileUri: "file:///c:/work/orders.sql" });
    expect(fileMediator.createUntitledFile).toHaveBeenCalledWith({ cloneFromFileId: "file-now", initialContent: "select 1" });
  });

  it("opens a run's SQL bound to its engine and connection once its file is closed", async () => {
    const { actions, fileMediator } = setup();
    await actions.openInNewTab(ENTRY);
    expect(fileMediator.createUntitledFile).toHaveBeenCalledWith({ mimeType: "application/x-test-sql", initialContent: "select 1" });
    expect(fileMediator.bindEngine).toHaveBeenCalledWith("new-1", "test-engine", "conn-1");
  });

  it("says when the run's engine is gone", async () => {
    const { actions } = setup();
    await expect(actions.openInNewTab({ ...ENTRY, engineId: "gone" })).rejects.toThrow("gone");
  });

  it("shows a run's plans in one tab of their own", async () => {
    const { actions, fileMediator } = setup();
    await actions.showPlan(ENTRY);
    expect(fileMediator.openFile).toHaveBeenCalledTimes(1);
    const [uri, hint] = fileMediator.openFile.mock.calls[0]!;
    expect(uri).toBe(historyPlanUri("entry-1"));
    expect(hint!.mimeType).toBe(HISTORY_PLAN_MIME_TYPE);
    expect(historyPlanDocumentOf({ persistentViewState: hint!.persistentViewState })).toMatchObject({ entryId: "entry-1", title: expect.stringMatching(/^Plan orders\.sql /) });
    expect(fileMediator.createUntitledFile).not.toHaveBeenCalled();
  });

  it("says when a run's plans are no longer kept", async () => {
    const { actions } = setup();
    await expect(actions.showPlan({ ...ENTRY, plansKept: false })).rejects.toThrow("no longer kept");
  });

  it("removes runs", async () => {
    const { actions, backend } = setup();
    await actions.remove([ENTRY]);
    expect(backend.removeQueryHistory).toHaveBeenCalledWith(["entry-1"]);
  });
});
