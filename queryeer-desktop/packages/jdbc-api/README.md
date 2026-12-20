# @queryeer/jdbc-api

TypeScript API for Queryeer Desktop plugins that extend its JDBC query engine: dialects and their connection forms, managed drivers, the SQL Databases tree and its actions.

## Installation

```bash
npm install --save-dev @queryeer/jdbc-api @queryeer/api
```

## Usage

```typescript
import type { JdbcDialectContribution, JdbcManagedDriverContribution } from "@queryeer/jdbc-api";
```

Since 0.27 the registries come from the JDBC engine's service: `context.services.require(JDBC_SERVICE)` gives `dialects`, `treeActions` and `treeContextMenu`; drivers stay on `context.jdbcDrivers`. Declare the JDBC engine as a dependency in `plugin.json` and in the frontend manifest: `queryengine.jdbc` (the old frontend id `core.queryengine.jdbc` still works). The context members `jdbcDialects`, `jdbcTreeActions` and `jdbcTreeContextMenu` left the `PluginContext` type in 0.28.

Since 0.28 the types are defined in this package, no longer in `@queryeer/api`; the driver types stay there and are re-exported here. Its versions follow Queryeer Desktop's.

## License

MIT
