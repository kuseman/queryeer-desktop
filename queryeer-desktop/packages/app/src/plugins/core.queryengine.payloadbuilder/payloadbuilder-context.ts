import type { PluginContext } from "@queryeer/api/plugin/Plugin";

let pluginContext: PluginContext | undefined;

/** Set in the payloadbuilder plugin's `activate`, for its stores and components that aren't handed the context. */
export function setPayloadbuilderPluginContext(context: PluginContext | undefined): void {
  pluginContext = context;
}

/** The payloadbuilder plugin's context, or undefined before it activated. */
export function findPayloadbuilderPluginContext(): PluginContext | undefined {
  return pluginContext;
}

/**
 * The payloadbuilder plugin's context. Throws before the plugin activated; a test sets a fake one with
 * `setPayloadbuilderPluginContext`.
 */
export function getPayloadbuilderPluginContext(): PluginContext {
  if (!pluginContext) {
    throw new Error("The payloadbuilder plugin hasn't activated");
  }
  return pluginContext;
}
