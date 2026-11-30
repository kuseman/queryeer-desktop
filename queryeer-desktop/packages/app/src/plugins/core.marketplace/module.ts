import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreMarketplacePlugin } from "./plugin";

export const pluginModule: PluginModule = {
  manifest: coreMarketplacePlugin.manifest,
  plugin: coreMarketplacePlugin
};
