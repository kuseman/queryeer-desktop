import type { PluginContext } from "@queryeer/api/plugin/Plugin";

let pluginContext: PluginContext | undefined;

/** Set in the JDBC plugin's `activate`, for its stores and components that aren't handed the context. */
export function setJdbcPluginContext(context: PluginContext | undefined): void {
  pluginContext = context;
}

/** The JDBC plugin's context, or undefined before it activated. */
export function findJdbcPluginContext(): PluginContext | undefined {
  return pluginContext;
}

/** The JDBC plugin's context. Throws before the plugin activated; a test sets a fake one with `setJdbcPluginContext`. */
export function getJdbcPluginContext(): PluginContext {
  if (!pluginContext) {
    throw new Error("The JDBC plugin hasn't activated");
  }
  return pluginContext;
}
