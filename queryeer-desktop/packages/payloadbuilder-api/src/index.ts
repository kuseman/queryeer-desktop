/**
 * The API of Queryeer's payloadbuilder query engine for plugins: catalogs and their settings panels. A plugin reaches the
 * registry through `context.services.get(PAYLOADBUILDER_SERVICE)`, with a dependency on `queryengine.payloadbuilder`.
 * Since 0.28 the definitions live here, no longer in `@queryeer/api`.
 */
export * from "./PayloadbuilderService.js";
export type * from "./PayloadbuilderCatalogExtension.js";
export type { PayloadbuilderEngineState } from "@queryeer/api/backend";
