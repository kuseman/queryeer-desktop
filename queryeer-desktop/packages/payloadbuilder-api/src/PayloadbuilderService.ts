import type { ServiceKey } from "@queryeer/api/plugin/PluginServices.js";
import type { PayloadbuilderCatalogRegistry } from "./PayloadbuilderCatalogExtension.js";

/**
 * What the payloadbuilder query engine offers the plugins that depend on it (`core.queryengine.payloadbuilder` in the
 * manifest's `dependencies`, usually optional). Since 0.27.
 */
export type PayloadbuilderService = {
  /** Catalogs: their settings panel and how a catalog instance is set up. */
  catalogs: PayloadbuilderCatalogRegistry;
};

/** `context.services.get(PAYLOADBUILDER_SERVICE)`, `undefined` when payloadbuilder isn't there. Since 0.27. */
export const PAYLOADBUILDER_SERVICE = "queryengine.payloadbuilder" as ServiceKey<PayloadbuilderService>;
