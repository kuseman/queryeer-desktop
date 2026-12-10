import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JdbcTreeNode } from "./jdbc-navigation-types";
import type { JdbcTreeContextMenuContribution } from "./jdbc-tree-context-menu-types";
import type { TreeAction } from "./tree-action-types";
import { createTreeActionProvider } from "./tree-action-provider";
import { getTreeActionRegistry } from "./tree-action-registry";

vi.mock("../core.expressions/runtime", () => ({
  getExpressionRuntime: () => ({
    renderTemplate: async (template: string) => template,
    evaluateBooleanSync: () => true
  })
}));

vi.mock("../core.commands/command-context-accessor", () => ({
  getCommandContext: () => ({})
}));

vi.mock("../core.panel.console/console-state", () => ({
  addFrontendLogEntry: vi.fn()
}));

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
    createUntitledFile: vi.fn(async () => ({ fileId: "new-file" })),
    applyRecoveredContent: vi.fn(),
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

  it("runs an execute action into the active editor's file, with its output in plain text", async () => {
    const { deps, run } = setup({ query: "select 1", mode: "execute", outputTarget: "output", outputId: "core.queryengine.output.text" });

    await run();

    expect(deps.setFileEngineBinding).toHaveBeenCalledWith("active-file", "conn-1", "sales");
    expect(deps.queryEngines.execute).toHaveBeenCalledWith({ fileId: "active-file", text: "select 1", outputId: "core.queryengine.output.text", format: "plain" });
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
    expect(deps.applyRecoveredContent).toHaveBeenCalledWith("new-file", "1");
  });
});
