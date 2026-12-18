import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreQueryPlanComparePlugin } from "./plugin";
import "./plancompare.css";

export const pluginModule: PluginModule = {
  manifest: coreQueryPlanComparePlugin.manifest,
  plugin: coreQueryPlanComparePlugin
};
