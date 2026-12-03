import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { metadataCacheExamplePlugin } from "./plugin.js";

export const pluginModule: PluginModule = {
  manifest: metadataCacheExamplePlugin.manifest,
  plugin: metadataCacheExamplePlugin
};
