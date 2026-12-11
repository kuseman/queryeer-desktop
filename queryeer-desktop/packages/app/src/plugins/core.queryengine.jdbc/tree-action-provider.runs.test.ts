import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JdbcTreeNode } from "./jdbc-navigation-types";
import type { JdbcTreeContextMenuContribution } from "./jdbc-tree-context-menu-types";
import type { TreeAction } from "./tree-action-types";
import { createTreeActionProvider } from "./tree-action-provider";
import { getTreeActionRegistry } from "./tree-action-registry";

const node: JdbcTreeNode = {
  id: "conn-1::db",
  connectionId: "conn-1",
  dialectId: "sqlserver",
  kind: "database",
  nodeType: "object",
  name: "sales",
  attributes: {},
  isExpanded: false,
  isLoaded: true,
  isLoading: false,
  loadError: undefined,
  childIds: []
};

function setup(action: Omit<TreeAction, "id" | "label" | "when">) {
  const contributions: JdbcTreeContextMenuContribution[] = [];
  const deps = {
    treeContextMenu: {
      registerContribution: vi.fn((contribution: JdbcTreeContextMenuContribution) => {
        contributions.push(contribution);
      }),
      unregisterContribution: vi.fn()
    },
    queryEngines: {
      execute: vi.fn(),
      executeAndCollect: vi.fn(async () => ({ resultSets: [{ schema: { columns: [{ name: "n" }] }, rows: [[1]] }] }))
    },
    expressions: {
      renderTemplate: vi.fn(async (template: string) => template),
      evaluateWhen: vi.fn(() => true)
    },
    createUntitledFile: vi.fn(async () => ({ fileId: "new-file" })),
    log: { error: vi.fn() },
    setFileEngineBinding: vi.fn(),
    getActiveFileId: vi.fn((): string | null => "active-file")
  };
  getTreeActionRegistry().setActions([{ id: "a", label: "Action", when: "", ...action }]);
  createTreeActionProvider(deps as unknown as Parameters<typeof createTreeActionProvider>[0]);
  const run = () => contributions.at(-1)!.run(node);
  return { deps, run };
}

describe("tree actions run through the public query engine API", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    getTreeActionRegistry().setActions([]);
  });

  it("runs an execute action on the node's connection in the active editor's output, without touching the editor", async () => {
    const { deps, run } = setup({ query: "select 1", mode: "execute", outputTarget: "output", outputId: "core.queryengine.output.text" });

    await run();

    expect(deps.setFileEngineBinding).not.toHaveBeenCalled();
    expect(deps.queryEngines.execute).toHaveBeenCalledWith({
      fileId: "active-file",
      text: "select 1",
      engineId: "jdbc",
      engineState: { connectionId: "conn-1", database: "sales" },
      outputId: "core.queryengine.output.text",
      format: "plain"
    });
  });

  it("runs an execute action in a new query tab", async () => {
    const { deps, run } = setup({ query: "select 1", mode: "execute", outputTarget: "newQueryAndExecute" });

    await run();
    vi.runAllTimers();

    expect(deps.queryEngines.execute).toHaveBeenCalledWith({ fileId: "new-file", text: "select 1", format: "plain" });
  });

  it("runs a rendered query in a new query tab", async () => {
    const { deps, run } = setup({ query: "select 2", mode: "render", outputTarget: "newQueryAndExecute" });

    await run();
    vi.runAllTimers();

    expect(deps.queryEngines.execute).toHaveBeenCalledWith({ fileId: "new-file", text: "select 2" });
  });

  it("collects the result without an editor for a new query tab, on the node's connection and database", async () => {
    const { deps, run } = setup({ query: "select 3", mode: "execute", outputTarget: "newQuery" });

    await run();

    expect(deps.queryEngines.executeAndCollect).toHaveBeenCalledWith({
      engineId: "jdbc",
      text: "select 3",
      engineState: { connectionId: "conn-1", database: "sales" }
    });
    expect(deps.createUntitledFile).toHaveBeenCalledWith(expect.objectContaining({ title: "Action - Result", initialContent: "1" }));
  });

  it("puts a rendered query in a new query tab", async () => {
    const { deps, run } = setup({ query: "select 4", mode: "render", outputTarget: "newQuery" });

    await run();

    expect(deps.createUntitledFile).toHaveBeenCalledWith(expect.objectContaining({ title: "Action", initialContent: "select 4" }));
    expect(deps.queryEngines.execute).not.toHaveBeenCalled();
  });

  it("logs a failing action to the Console with its label", async () => {
    const { deps, run } = setup({ query: "select 5", mode: "execute", outputTarget: "newQuery" });
    const failure = new Error("connection refused");
    deps.queryEngines.executeAndCollect.mockRejectedValueOnce(failure);

    await run();

    expect(deps.log.error).toHaveBeenCalledWith("Tree action 'Action' failed", failure);
  });
});
