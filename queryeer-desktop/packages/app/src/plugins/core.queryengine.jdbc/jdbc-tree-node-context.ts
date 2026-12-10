import type { CommandContextScope, PluginContext } from "@queryeer/api/plugin/Plugin";
import { findJdbcPluginContext } from "./jdbc-context";
import type { JdbcTreeNode } from "./jdbc-navigation-types";

const TREE_NODE_SCOPE_ID = "core.queryengine.jdbc.treeNode";

let current: { context: PluginContext; scope: CommandContextScope } | undefined;

/** The selected tree node's values in the command context (`node.kind`, `node.name`, …), for when-expressions. */
export function activateTreeNode(node: JdbcTreeNode): void {
  const context = findJdbcPluginContext();
  if (!context) {
    return;
  }
  if (current?.context !== context) {
    // The plugin activated again: its earlier scope belongs to the earlier activation
    current?.scope.dispose();
    current = { context, scope: context.commands.createContextScope(TREE_NODE_SCOPE_ID) };
  }
  current.scope.update(buildNodeContext(node));
  current.scope.activate();
}

function buildNodeContext(node: JdbcTreeNode): Record<string, unknown> {
  return {
    node: {
      kind: node.kind,
      name: node.name,
      fullName: node.fullName ?? "",
      nodeType: node.nodeType,
      connectionId: node.connectionId,
      dialectId: node.dialectId,
      attributes: node.attributes ?? {}
    }
  };
}
