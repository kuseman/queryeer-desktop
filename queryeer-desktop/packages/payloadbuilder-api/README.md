# @queryeer/payloadbuilder-api

TypeScript API for Queryeer Desktop plugins that extend its payloadbuilder query engine: catalogs and their settings panels.

## Installation

```bash
npm install --save-dev @queryeer/payloadbuilder-api @queryeer/api
```

## Usage

```typescript
import type { PayloadbuilderCatalogContribution } from "@queryeer/payloadbuilder-api";
```

Since 0.27 the registry comes from the payloadbuilder engine's service: `context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs`, `undefined` when payloadbuilder isn't there. Declare the payloadbuilder engine as a dependency in `plugin.json` (`queryengine.payloadbuilder`) and in the frontend manifest (`core.queryengine.payloadbuilder`), optional when the plugin also works without it. The context member `payloadbuilderCatalog` is deprecated.

Its versions follow Queryeer Desktop's. Since 0.24 it re-exports these types from `@queryeer/api`, where they still live; import them from this package, and the imports stay the same when they move here.

## License

MIT
