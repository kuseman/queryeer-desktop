import type { PluginLog } from "@queryeer/api/plugin/PluginLog";
import { serviceKey, type PluginServices } from "@queryeer/api/plugin/PluginServices";

type DeprecatedEngineMember = {
  /** The member on `context`. */
  member: string;
  /** The engine's service id, also its plugin id. */
  serviceId: string;
  /** The service's field that replaces the member. */
  field: string;
  /** What to use instead. */
  replacement: string;
};

/**
 * The context members of the JDBC and payloadbuilder engines from before the engines became plugins. They left the
 * `PluginContext` type in 0.28 (documentation/ENGINE_MOVE_SPEC.md, D1), with their types, which are now in
 * `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`.
 */
export const DEPRECATED_ENGINE_MEMBERS: readonly DeprecatedEngineMember[] = Object.freeze([
  {
    member: "jdbcDialects",
    serviceId: "queryengine.jdbc",
    field: "dialects",
    replacement: "context.services.require(JDBC_SERVICE).dialects from @queryeer/jdbc-api"
  },
  {
    member: "jdbcTreeActions",
    serviceId: "queryengine.jdbc",
    field: "treeActions",
    replacement: "context.services.require(JDBC_SERVICE).treeActions from @queryeer/jdbc-api"
  },
  {
    member: "jdbcTreeContextMenu",
    serviceId: "queryengine.jdbc",
    field: "treeContextMenu",
    replacement: "context.services.require(JDBC_SERVICE).treeContextMenu from @queryeer/jdbc-api"
  },
  {
    member: "payloadbuilderCatalog",
    serviceId: "queryengine.payloadbuilder",
    field: "catalogs",
    replacement: "context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs from @queryeer/payloadbuilder-api"
  }
]);

/**
 * Keeps the deprecated engine members working for a plugin built against an older API: each reads the engine's
 * service, which the plugin sees when it depends on the engine (old or new id), and is undefined otherwise. The first
 * read of each member warns in the plugin's log. Defined on the finished context, as getters that aren't enumerable,
 * so spreading the context doesn't read them.
 */
export function defineDeprecatedEngineMembers<T extends { services: PluginServices; log: PluginLog }>(context: T): T {
  const warned = new Set<string>();
  for (const { member, serviceId, field, replacement } of DEPRECATED_ENGINE_MEMBERS) {
    Object.defineProperty(context, member, {
      configurable: true,
      enumerable: false,
      get: () => {
        const service = context.services.get(serviceKey<Record<string, unknown>>(serviceId));
        if (!warned.has(member)) {
          warned.add(member);
          context.log.warn(
            `context.${member} was removed in Queryeer 0.28: use ${replacement}, with a dependency on ${serviceId}.` +
              (service ? "" : ` It is undefined: ${serviceId} isn't a dependency of this plugin, or isn't active.`)
          );
        }
        return service?.[field];
      }
    });
  }
  return context;
}
