import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { setJdbcPluginContext } from "./jdbc-context";
import type { JdbcTreeNode } from "./jdbc-navigation-types";
import { activateTreeNode } from "./jdbc-tree-node-context";

const node: JdbcTreeNode = {
  id: "conn-1::dbo::orders",
  connectionId: "conn-1",
  dialectId: "sqlserver",
  kind: "table",
  nodeType: "object",
  name: "orders",
  fullName: "dbo.orders",
  attributes: { schema: "dbo" },
  isExpanded: false,
  isLoaded: true,
  isLoading: false,
  loadError: undefined,
  childIds: []
};

function fakeContext() {
  const scope = { update: vi.fn(), activate: vi.fn(), dispose: vi.fn() };
  const context = { commands: { createContextScope: vi.fn(() => scope) } };
  return { context, scope };
}

describe("the JDBC tree's selected node in the command context", () => {
  afterEach(() => {
    setJdbcPluginContext(undefined);
  });

  it("puts the selected node in one scope of the plugin, and activates it", () => {
    const { context, scope } = fakeContext();
    setJdbcPluginContext(context as unknown as PluginContext);

    activateTreeNode(node);
    activateTreeNode({ ...node, name: "customers" });

    expect(context.commands.createContextScope).toHaveBeenCalledOnce();
    expect(context.commands.createContextScope).toHaveBeenCalledWith("core.queryengine.jdbc.treeNode");
    expect(scope.update).toHaveBeenNthCalledWith(1, {
      node: { kind: "table", name: "orders", fullName: "dbo.orders", nodeType: "object", connectionId: "conn-1", dialectId: "sqlserver", attributes: { schema: "dbo" } }
    });
    expect(scope.update).toHaveBeenLastCalledWith({ node: expect.objectContaining({ name: "customers" }) });
    expect(scope.activate).toHaveBeenCalledTimes(2);
  });

  it("moves to a new scope when the plugin activates again", () => {
    const first = fakeContext();
    setJdbcPluginContext(first.context as unknown as PluginContext);
    activateTreeNode(node);

    const second = fakeContext();
    setJdbcPluginContext(second.context as unknown as PluginContext);
    activateTreeNode(node);

    expect(first.scope.dispose).toHaveBeenCalledOnce();
    expect(second.scope.update).toHaveBeenCalledOnce();
  });

  it("does nothing before the plugin activated", () => {
    expect(() => activateTreeNode(node)).not.toThrow();
  });
});
