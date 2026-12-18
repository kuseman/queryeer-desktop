import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreQueryHistoryPlugin } from "./plugin";
import "./queryhistory.css";

export const pluginModule: PluginModule = {
  manifest: coreQueryHistoryPlugin.manifest,
  plugin: coreQueryHistoryPlugin
};
