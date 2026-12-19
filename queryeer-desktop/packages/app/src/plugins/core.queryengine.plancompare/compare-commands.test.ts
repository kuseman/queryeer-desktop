import { describe, expect, it, vi } from "vitest";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import type { QueryHistoryApi, QueryHistoryToolbarAction } from "../core.queryengine.history/api";
import { COMPARE_QUERY_PLANS_COMMAND_ID, COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID, registerPlanCompareCommands } from "./compare-commands";
import { PLAN_COMPARE_STATE_KEY, planCompareUri } from "./compare-document";

function run(id: string, startedAt: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "orders.sql",
    engineId: "jdbc",
    text: "select 1",
    intent: "plan.actual",
    startedAt,
    status: "completed",
    planCount: 1,
    plansKept: true,
    ...overrides
  };
}

function setup(entries: QueryHistoryListEntry[], openFile?: { fileId: string; uri: string }) {
  const commands = new Map<string, { handler: () => Promise<void>; enablement?: string }>();
  const context = {
    commands: { registerCommand: vi.fn((command: { id: string; handler: () => Promise<void>; enablement?: string }) => {
      commands.set(command.id, command);
      return { dispose: vi.fn() };
    }) },
    layout: { registerToolbarAction: vi.fn(() => ({ dispose: vi.fn() })) },
    fileMediator: { getActiveFileId: () => "file-1", openFile: vi.fn(async () => ({})) },
    files: { getFile: (fileId: string) => (openFile?.fileId === fileId ? openFile : undefined) },
    notifications: { notify: vi.fn() }
  };
  const toolbar: QueryHistoryToolbarAction[] = [];
  const history = {
    list: async () => entries,
    getRun: async () => undefined,
    subscribe: () => () => undefined,
    open: vi.fn(async () => undefined),
    registerToolbarAction: vi.fn((action: QueryHistoryToolbarAction) => {
      toolbar.push(action);
      return { dispose: vi.fn() };
    })
  } satisfies QueryHistoryApi;
  registerPlanCompareCommands(context as never, history);
  return { context, commands, history, toolbar };
}

describe("plan compare commands", () => {
  it("compares the file's latest plan with the one before, the same intent first", async () => {
    const { context, commands } = setup([
      run("latest", "2026-12-18T10:30:00.000Z"),
      run("estimated", "2026-12-18T10:20:00.000Z", { intent: "plan.estimated" }),
      run("earlier", "2026-12-18T10:10:00.000Z"),
      run("other-file", "2026-12-18T10:25:00.000Z", { fileId: "file-2" })
    ]);
    await commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)!.handler();

    expect(context.fileMediator.openFile).toHaveBeenCalledWith(planCompareUri("earlier", "latest"), expect.objectContaining({
      persistentViewState: { [PLAN_COMPARE_STATE_KEY]: expect.objectContaining({ entryA: "earlier", entryB: "latest" }) }
    }));
    expect(context.layout.registerToolbarAction).toHaveBeenCalledWith(expect.objectContaining({ commandId: COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID, order: 47 }));
    expect(commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)?.enablement).toBe("hasActiveQueryExecutableFile && hasActiveQueryPlanDialect");
  });

  it("finds the runs of a saved file from before it was opened again", async () => {
    const uri = "file:///c:/work/orders.sql";
    const { context, commands } = setup([
      run("today", "2026-12-18T10:30:00.000Z", { fileId: "file-1", fileUri: uri }),
      run("yesterday", "2026-12-17T10:10:00.000Z", { fileId: "file-from-yesterday", fileUri: uri }),
      run("untitled", "2026-12-17T10:20:00.000Z", { fileId: "file-untitled" })
    ], { fileId: "file-1", uri });
    await commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)!.handler();
    expect(context.fileMediator.openFile).toHaveBeenCalledWith(planCompareUri("yesterday", "today"), expect.anything());
  });

  it("says what to do when there is nothing to compare", async () => {
    const none = setup([]);
    await none.commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)!.handler();
    expect(none.context.notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("Estimated Plan") }));

    const one = setup([run("only", "2026-12-18T10:30:00.000Z")]);
    await one.commands.get(COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID)!.handler();
    expect(one.context.notifications.notify).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("no earlier plan") }));
    expect(one.context.fileMediator.openFile).not.toHaveBeenCalled();
  });

  it("opens the history with only runs that have plans to pick two", async () => {
    const { commands, history } = setup([]);
    await commands.get(COMPARE_QUERY_PLANS_COMMAND_ID)!.handler();
    expect(history.open).toHaveBeenCalledWith({ withPlanOnly: true });
  });

  it("adds Compare Plans to the history's toolbar, for two selected runs with plans, the older as A", async () => {
    const { context, toolbar } = setup([]);
    const compare = toolbar.find((action) => action.label === "Compare Plans")!;
    const older = run("old", "2026-12-18T11:00:00.000Z");
    const newer = run("new", "2026-12-18T11:30:00.000Z");
    expect(compare.isEnabled([newer])).toBe(false);
    expect(compare.isEnabled([newer, run("none", "2026-12-18T11:10:00.000Z", { plansKept: false })])).toBe(false);
    expect(compare.isEnabled([newer, older])).toBe(true);
    await compare.run([newer, older]);
    expect(context.fileMediator.openFile).toHaveBeenCalledWith(planCompareUri("old", "new"), expect.anything());
  });
});
