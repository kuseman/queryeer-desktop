import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreJdbcDriversPlugin } from "./plugin";

export const pluginModule: PluginModule = {
  manifest: coreJdbcDriversPlugin.manifest,
  plugin: coreJdbcDriversPlugin
};
