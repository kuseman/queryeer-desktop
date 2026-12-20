/**
 * The API of Queryeer's JDBC query engine for plugins: dialects and their connection forms, the SQL Databases tree and
 * its actions. A plugin reaches the registries through `context.services.require(JDBC_SERVICE)`, with a dependency on
 * `queryengine.jdbc`. Since 0.28 the definitions live here, no longer in `@queryeer/api`.
 *
 * Managed drivers stay in Queryeer (`context.jdbcDrivers`, `@queryeer/api/queryengine/JdbcDriverExtension`): drivers are
 * process-wide. Their types are re-exported here for convenience.
 */
export * from "./JdbcService.js";
export type * from "./JdbcDialectExtension.js";
export * from "./JdbcNavigationTypes.js";
export type * from "./JdbcTreeContextMenuExtension.js";
export type * from "./JdbcTreeContributionExtension.js";
export * from "./TreeActionSettings.js";
export type * from "./TreeActionTemplateContribution.js";
export type * from "@queryeer/api/queryengine/JdbcDriverExtension";
export type {
  JdbcConnectionSessionEntry,
  JdbcConnectionSessionStatus,
  JdbcEngineState,
  JdbcSchemaCrawlStatus,
  JdbcSchemaRefreshPayload,
  JdbcSchemaStatusPayload
} from "@queryeer/api/backend";
