import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { getConfiguredJdbcConnections } from "./jdbc-settings";
import { JDBC_NAV_DB_KEY } from "./jdbc-navigation-types";
import { jdbcDialectSupportsQueryPlan } from "./jdbc-dialect-registry";
import { FILE_DATABASE_METADATA_KEY } from "@queryeer/api/queryengine/QueryEngineTypes";

export const JDBC_CTX_DATABASE = "core.queryengine.jdbc.database";
export const JDBC_CTX_CONNECTION_TITLE = "core.queryengine.jdbc.connectionTitle";
export const JDBC_CTX_DIALECT_ID = "core.queryengine.jdbc.dialectId";
export const JDBC_CTX_SUPPORTS_QUERY_PLAN = "core.queryengine.jdbc.supportsQueryPlan";

export function writeJdbcContextMetadata(
  fileId: string,
  connectionId: string | undefined,
  database: string | undefined,
  files: Pick<FilesRegistry, "getFile" | "updateFile">
): void {
  const file = files.getFile(fileId);
  if (!file) return;

  const metadata = { ...(file.metadata ?? {}) };

  const conn = connectionId
    ? getConfiguredJdbcConnections().find((c) => c.connectionId === connectionId && c.enabled !== false)
    : undefined;

  if (conn) {
    const dialectId = conn.dialectId ?? "jdbc";
    metadata[JDBC_CTX_CONNECTION_TITLE] = conn?.title?.trim() || connectionId;
    metadata[JDBC_CTX_DIALECT_ID] = dialectId;
    metadata[JDBC_CTX_SUPPORTS_QUERY_PLAN] = jdbcDialectSupportsQueryPlan(dialectId);
  } else {
    delete metadata[JDBC_CTX_CONNECTION_TITLE];
    delete metadata[JDBC_CTX_DIALECT_ID];
    delete metadata[JDBC_CTX_SUPPORTS_QUERY_PLAN];
  }

  // Both keys: core's SQL features read the generic one; JDBC's own key stays for `when` expressions
  // (`activeFile.metadata.core.queryengine.jdbc.database`)
  if (conn && database) {
    metadata[JDBC_CTX_DATABASE] = database;
    metadata[FILE_DATABASE_METADATA_KEY] = database;
  } else {
    delete metadata[JDBC_CTX_DATABASE];
    delete metadata[FILE_DATABASE_METADATA_KEY];
  }

  files.updateFile(fileId, { metadata });
}

export function initJdbcFileBinding(
  fileId: string,
  connectionId: string,
  database: string | undefined,
  files: Pick<FilesRegistry, "getFile" | "updateFile" | "setEditorState">
): void {
  if (database) {
    files.setEditorState(fileId, JDBC_NAV_DB_KEY, { connectionId, database });
  }
  files.updateFile(fileId, {
    engineBinding: { engineId: "jdbc", connectionId }
  });
  writeJdbcContextMetadata(fileId, connectionId, database, files);
}
