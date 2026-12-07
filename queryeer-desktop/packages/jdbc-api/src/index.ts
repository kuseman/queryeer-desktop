/**
 * The API of Queryeer's JDBC query engine for plugins: dialects and their connection forms, managed drivers, the SQL
 * Databases tree and its actions. Since 0.27 a plugin reaches the registries through `context.services.require(JDBC_SERVICE)`;
 * the context members `jdbcDialects`, `jdbcTreeContextMenu` and `jdbcTreeActions` are deprecated. Drivers stay on
 * `context.jdbcDrivers`.
 *
 * Since 0.24 the definitions are re-exported from `@queryeer/api`, where they still live. Import them from here: when
 * they move into this package, these imports stay the same.
 */
export * from "@queryeer/api/queryengine/JdbcService";
export type * from "@queryeer/api/queryengine/JdbcDialectExtension";
export type * from "@queryeer/api/queryengine/JdbcDriverExtension";
export * from "@queryeer/api/queryengine/JdbcNavigationTypes";
export type * from "@queryeer/api/queryengine/JdbcTreeContextMenuExtension";
export type * from "@queryeer/api/queryengine/JdbcTreeContributionExtension";
export * from "@queryeer/api/settings/TreeActionSettings";
export type * from "@queryeer/api/settings/TreeActionTemplateContribution";
export type {
  JdbcConnectionSessionEntry,
  JdbcConnectionSessionStatus,
  JdbcEngineState,
  JdbcSchemaCrawlStatus,
  JdbcSchemaRefreshPayload,
  JdbcSchemaStatusPayload
} from "@queryeer/api/backend";
