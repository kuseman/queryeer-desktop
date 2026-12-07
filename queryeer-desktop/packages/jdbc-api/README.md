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

Since 0.27 the registries come from the JDBC engine's service: `context.services.require(JDBC_SERVICE)` gives `dialects`, `treeActions` and `treeContextMenu`; drivers stay on `context.jdbcDrivers`. Declare the JDBC engine as a dependency in `plugin.json` (`queryengine.jdbc`) and in the frontend manifest (`core.queryengine.jdbc`). The context members `jdbcDialects`, `jdbcTreeActions` and `jdbcTreeContextMenu` are deprecated.

Its versions follow Queryeer Desktop's. Since 0.24 it re-exports these types from `@queryeer/api`, where they still live; import them from this package, and the imports stay the same when they move here.

## License

MIT
