import type { PluginLog } from "@queryeer/api/plugin/PluginLog";
import { addFrontendLogEntry } from "../../plugins/core.panel.console/console-state";

/** `context.log`: Console panel entries with the plugin's id as their source. */
export function createPluginLog(pluginId: string): PluginLog {
  return {
    info: (message) => addFrontendLogEntry("info", pluginId, String(message)),
    warn: (message) => addFrontendLogEntry("warn", pluginId, String(message)),
    error: (message, error) => {
      const reason = error === undefined ? "" : `: ${error instanceof Error ? error.message : String(error)}`;
      addFrontendLogEntry("error", pluginId, `${String(message)}${reason}`);
      if (error !== undefined) {
        console.error(`[${pluginId}] ${String(message)}`, error);
      }
    }
  };
}
