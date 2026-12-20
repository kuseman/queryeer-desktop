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

Since 0.27 the registry comes from the payloadbuilder engine's service: `context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs`, `undefined` when payloadbuilder isn't there. Declare the payloadbuilder engine as a dependency in `plugin.json` and in the frontend manifest: `queryengine.payloadbuilder` (the old frontend id `core.queryengine.payloadbuilder` still works), optional when the plugin also works without it. The context member `payloadbuilderCatalog` left the `PluginContext` type in 0.28.

Since 0.28 the types are defined in this package, no longer in `@queryeer/api`. Its versions follow Queryeer Desktop's.

## License

MIT
