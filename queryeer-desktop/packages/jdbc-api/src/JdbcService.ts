import type { ServiceKey } from "@queryeer/api/plugin/PluginServices.js";
import type { JdbcDialectRegistry } from "./JdbcDialectExtension.js";
import type { JdbcTreeContextMenuRegistry } from "./JdbcTreeContextMenuExtension.js";
import type { JdbcTreeActionRegistry } from "./TreeActionTemplateContribution.js";

/**
 * What the JDBC query engine offers the plugins that depend on it (`core.queryengine.jdbc` in the manifest's
 * `dependencies`). JDBC drivers stay on `context.jdbcDrivers`: Queryeer manages them, and approvals belong to the
 * plugin that registers a driver. Since 0.27.
 */
export type JdbcService = {
  /** A dialect's frontend additions: a custom connection form, its subtitle and validation, query plan support. */
  dialects: JdbcDialectRegistry;
  /** Templates for the user's JDBC tree actions (Settings → Tree Actions). */
  treeActions: JdbcTreeActionRegistry;
  /** Items in the SQL Databases tree's context menu. */
  treeContextMenu: JdbcTreeContextMenuRegistry;
  /** The user's connections (Settings → SQL Databases), e.g. to pick one. */
  connections: JdbcConnections;
};

/** A connection the user configured, without its credentials. Since 0.27. */
export type JdbcConnectionSummary = {
  connectionId: string;
  /** What the user named it; may be empty. */
  title?: string;
  dialectId: string;
  enabled: boolean;
};

/** Since 0.27. */
export type JdbcConnections = {
  /** All configured connections, enabled or not, in the user's order. Empty before settings have loaded. */
  list: () => JdbcConnectionSummary[];
  /** The connection's databases, cached like the SQL Databases tree's. Rejects when the connection fails. */
  listDatabases: (connectionId: string) => Promise<string[]>;
};

/** `context.services.require(JDBC_SERVICE)`. Since 0.27. */
export const JDBC_SERVICE = "queryengine.jdbc" as ServiceKey<JdbcService>;
