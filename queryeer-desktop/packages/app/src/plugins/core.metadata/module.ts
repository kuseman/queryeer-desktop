import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreMetadataPlugin } from "./plugin";
import "./metadata-panel.css";

export const pluginModule: PluginModule = {
  manifest: coreMetadataPlugin.manifest,
  plugin: coreMetadataPlugin
};
