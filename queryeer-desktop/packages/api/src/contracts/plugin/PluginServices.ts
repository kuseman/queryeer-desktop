import type { Disposable } from "../editor/EditorApi.js";
import type { PluginIdentity } from "./Plugin.js";

/**
 * A typed id of a service one plugin offers others through `context.services`. The type exists only at compile time:
 * at runtime the key is its string, so it matches across plugins that each bundle their own copy of the package that
 * declares it. Since 0.27.
 */
export type ServiceKey<T> = string & { readonly __serviceType?: (value: T) => T };

/** Declares a service key, e.g. `export const JDBC_SERVICE = serviceKey<JdbcService>("queryengine.jdbc")`. Since 0.27. */
export function serviceKey<T>(id: string): ServiceKey<T> {
  return id as ServiceKey<T>;
}

/**
 * Services between plugins, like the backend's `services()`. A plugin offers one with `provide` in its `activate`; the
 * plugins that depend on it (in their manifest's `dependencies`) activate after it and look it up with `get` or
 * `require`. Since 0.27.
 */
export type PluginServices = {
  /**
   * Offers a service to the plugins that depend on this one. `create` runs once per consuming plugin, on its first
   * lookup, with that plugin's identity, so the provider can tell its consumers apart. When `create` throws, the lookup
   * throws (naming this plugin) and the next lookup tries again. One provider per key: a second `provide` of a key that
   * is provided throws. Disposing withdraws the service from later lookups; instances already handed out stay with
   * their consumers. A plugin whose `activate` throws loses the services it provided.
   */
  provide<T>(key: ServiceKey<T>, create: (consumer: PluginIdentity) => T): Disposable;
  /**
   * The service, when a plugin this one depends on provides it: a required dependency, or an optional one that
   * activated. Otherwise `undefined`, also when a plugin that isn't a dependency provides it.
   */
  get<T>(key: ServiceKey<T>): T | undefined;
  /** Like `get`, for a service the plugin can't work without; throws with what to check when it's missing. */
  require<T>(key: ServiceKey<T>): T;
};
