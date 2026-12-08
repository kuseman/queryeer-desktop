import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { createContextChain } from "../../core.commands/context-chain";
import { setCommandContextChain } from "../../core.commands/command-context-accessor";
import { ContextPriority } from "../../core.commands/context-priority";
import { registerQueryPlanActions, SHOW_ESTIMATED_PLAN_COMMAND_ID, TOGGLE_ACTUAL_PLAN_COMMAND_ID } from "./plan-actions";
import { registerQueryPlanSupport } from "./plan-support";

const mocks = vi.hoisted(() => ({
  requestExecuteMock: vi.fn(),
  registerExecutionContextProviderMock: vi.fn((_provider: unknown) => () => undefined),
  readViewStateMock: vi.fn((_fileId: string, _sessionId: string): { includeActualPlan?: boolean } => ({})),
  setIncludeActualPlanMock: vi.fn()
}));

vi.mock("../QueryEngineService", () => ({
  getQueryEngineService: () => ({
    requestExecute: mocks.requestExecuteMock,
    registerExecutionContextProvider: mocks.registerExecutionContextProviderMock
  })
}));

vi.mock("../QueryViewStateStore", () => ({
  getQueryViewStateStore: () => ({
    read: mocks.readViewStateMock,
    setIncludeActualPlan: mocks.setIncludeActualPlanMock
  })
}));

type Provider = (params: {
  engineId?: string;
  text: string;
  fileId: string;
  targetOutputSessionId?: string;
  options?: Record<string, unknown>;
}) => { options?: Record<string, unknown> } | undefined;

function file(fileId: string, engineId?: string): FileEntity {
  return {
    fileId,
    version: 1,
    uri: `file:///${fileId}.sql`,
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: "then",
    ...(engineId ? { engineBinding: { engineId } } : {})
  };
}

function createContext(activeFileId: string | null = null) {
  const files = new Map([["file-1", file("file-1", "plans")], ["file-2", file("file-2", "plans")], ["file-3", file("file-3", "other")]]);
  return {
    commands: { registerCommand: vi.fn((_command: unknown) => ({ dispose: vi.fn() })) },
    layout: { registerToolbarAction: vi.fn((_action: unknown) => ({ dispose: vi.fn() })) },
    files: { getFile: vi.fn((fileId: string) => files.get(fileId)) },
    fileMediator: { getActiveFileId: vi.fn(() => activeFileId) }
  };
}

function command(context: ReturnType<typeof createContext>, id: string) {
  const call = context.commands.registerCommand.mock.calls.find((entry) => (entry[0] as { id: string }).id === id);
  return call?.[0] as { id: string; enablement?: string; handler: () => Promise<void> };
}

describe("query plan actions", () => {
  let support: { dispose: () => void };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readViewStateMock.mockReturnValue({});
    setCommandContextChain(createContextChain());
    support = registerQueryPlanSupport("plans", { supportsQueryPlan: () => true });
  });

  afterEach(() => {
    support.dispose();
  });

  it("registers Estimated Plan and Actual Plan, shown for files that support query plans", () => {
    const context = createContext();
    registerQueryPlanActions(context as unknown as PluginContext);

    expect(command(context, SHOW_ESTIMATED_PLAN_COMMAND_ID).enablement).toBe("backendHealthy && hasActiveQueryExecutableFile && hasActiveQueryPlanDialect");
    expect(command(context, TOGGLE_ACTUAL_PLAN_COMMAND_ID).enablement).toContain("hasActiveQueryPlanDialect");
    expect(context.layout.registerToolbarAction).toHaveBeenCalledWith(expect.objectContaining({
      id: "core.queryengine.toolbar.showEstimatedPlan",
      order: 45,
      commandId: SHOW_ESTIMATED_PLAN_COMMAND_ID,
      when: "hasActiveQueryExecutableFile && hasActiveQueryPlanDialect"
    }));
    expect(context.layout.registerToolbarAction).toHaveBeenCalledWith(expect.objectContaining({
      id: "core.queryengine.toolbar.includeActualPlan",
      order: 46,
      commandId: TOGGLE_ACTUAL_PLAN_COMMAND_ID,
      when: "hasActiveQueryExecutableFile && hasActiveQueryPlanDialect"
    }));
  });

  it("Estimated Plan runs the query for the plan, into the Query Plan output", async () => {
    const context = createContext();
    registerQueryPlanActions(context as unknown as PluginContext);

    await command(context, SHOW_ESTIMATED_PLAN_COMMAND_ID).handler();

    expect(mocks.requestExecuteMock).toHaveBeenCalledWith({
      outputIdOverride: "core.graph.queryPlanOutput",
      optionsOverride: { intent: "plan.estimated", requestedArtifacts: [{ capability: "plan", kind: "graph" }] }
    });
  });

  it("Actual Plan toggles the active file's view state", async () => {
    const context = createContext("file-1");
    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: false });
    registerQueryPlanActions(context as unknown as PluginContext);

    await command(context, TOGGLE_ACTUAL_PLAN_COMMAND_ID).handler();

    expect(mocks.setIncludeActualPlanMock).toHaveBeenCalledWith("file-1", "file-1", true);
  });

  it("Actual Plan prefers the focused editor's file over a stale mediator active file", async () => {
    const context = createContext("file-1");
    const chain = createContextChain();
    chain.register({
      id: "focused-editor",
      priority: ContextPriority.EDITOR_INSTANCE,
      context: { editorFocus: true, activeFileId: "file-2", activeEditorGroupId: "group-2" }
    });
    setCommandContextChain(chain);
    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: false });
    registerQueryPlanActions(context as unknown as PluginContext);

    await command(context, TOGGLE_ACTUAL_PLAN_COMMAND_ID).handler();

    expect(mocks.setIncludeActualPlanMock).toHaveBeenCalledWith("file-2", "core.queryengine:group-2", true);
  });

  it("with Actual Plan pressed, a run of a file that supports plans asks for the actual plan", () => {
    const context = createContext();
    registerQueryPlanActions(context as unknown as PluginContext);
    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0][0] as Provider;
    const run = (fileId: string, engineId: string, options?: Record<string, unknown>) =>
      provider({ engineId, text: "select 1", fileId, targetOutputSessionId: "session-1", ...(options ? { options } : {}) })?.options;

    expect(run("file-1", "plans")).toBeUndefined();

    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: true });
    expect(run("file-1", "plans", { dialectOptions: { a: 1 } })).toEqual({
      dialectOptions: { a: 1 },
      intent: "plan.actual",
      requestedArtifacts: [{ capability: "plan", kind: "graph" }]
    });
    expect(mocks.readViewStateMock).toHaveBeenLastCalledWith("file-1", "session-1");

    // Another intent (Estimated Plan) wins; an engine without plan support, or another engine running the file, is left alone
    expect(run("file-1", "plans", { intent: "plan.estimated" })).toBeUndefined();
    expect(run("file-3", "other")).toBeUndefined();
    expect(run("file-1", "other")).toBeUndefined();
  });
});
