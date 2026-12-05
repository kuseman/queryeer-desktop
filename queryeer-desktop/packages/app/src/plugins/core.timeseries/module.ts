import type { PluginModule } from "@queryeer/api/plugin/PluginModule";
import { coreTimeSeriesPlugin } from "./plugin";
import "uplot/dist/uPlot.min.css";
import "./timeseries.css";

export const pluginModule: PluginModule = {
  manifest: coreTimeSeriesPlugin.manifest,
  plugin: coreTimeSeriesPlugin
};
