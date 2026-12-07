import type { PluginIdentity } from "@queryeer/api/plugin/Plugin";
import type { PluginServices, ServiceKey } from "@queryeer/api/plugin/PluginServices";
import { toDisposable } from "./disposables";

type Provision = {
  providerId: string;
  create: (consumer: PluginIdentity) => unknown;
  /** Per consuming plugin id, its instance, created on its first lookup. */
  instances: Map<string, unknown>;
};

/** The services plugins offer each other (`context.services`), with one view per plugin. */
export class PluginServiceHost {
  private readonly provisions = new Map<string, Provision>();

  /**
   * `context.services` for one plugin. `isDependency(providerId)` says whether that provider is one of its dependencies
   * that activated, the only ones whose services it can look up (besides its own).
   */
  public forPlugin(plugin: PluginIdentity, isDependency: (providerId: string) => boolean): PluginServices {
    const lookup = (key: string): { provision?: Provision; visible: boolean; service?: unknown } => {
      const provision = this.provisions.get(key);
      if (!provision || (provision.providerId !== plugin.id && !isDependency(provision.providerId))) {
        return { provision, visible: false };
      }
      if (!provision.instances.has(plugin.id)) {
        let service: unknown;
        try {
          service = provision.create(plugin);
        } catch (error) {
          // Not cached: the next lookup tries again
          throw new Error(
            `Plugin '${provision.providerId}' failed to create service '${key}' for '${plugin.id}': ${error instanceof Error ? error.message : String(error)}`,
            { cause: error }
          );
        }
        provision.instances.set(plugin.id, service);
      }
      return { provision, visible: true, service: provision.instances.get(plugin.id) };
    };

    return {
      provide: <T>(key: ServiceKey<T>, create: (consumer: PluginIdentity) => T) => {
        const existing = this.provisions.get(key);
        if (existing) {
          throw new Error(`Service '${key}' is already provided by '${existing.providerId}', so '${plugin.id}' can't provide it`);
        }
        const provision: Provision = { providerId: plugin.id, create, instances: new Map() };
        this.provisions.set(key, provision);
        return toDisposable(() => {
          if (this.provisions.get(key) === provision) {
            this.provisions.delete(key);
          }
        });
      },
      get: <T>(key: ServiceKey<T>) => lookup(key).service as T | undefined,
      require: <T>(key: ServiceKey<T>): T => {
        const { provision, visible, service } = lookup(key);
        if (visible && service !== undefined && service !== null) {
          return service as T;
        }
        if (visible) {
          throw new Error(`Plugin '${provision?.providerId}' provides service '${key}', but created none for '${plugin.id}'.`);
        }
        if (provision) {
          throw new Error(
            `Service '${key}' is provided by '${provision.providerId}', which isn't a dependency of '${plugin.id}' that activated. ` +
              "Add it to the manifest's dependencies; Observability shows why a dependency didn't activate."
          );
        }
        throw new Error(
          `No plugin provides service '${key}' to '${plugin.id}'. The plugin that provides it must be a dependency in the ` +
            "manifest, so it activates first, and must have activated: Observability shows why a plugin didn't."
        );
      }
    };
  }

  /** Withdraws every service a plugin provides, e.g. when its `activate` failed after providing one. */
  public withdrawAll(providerId: string): void {
    for (const [key, provision] of this.provisions) {
      if (provision.providerId === providerId) {
        this.provisions.delete(key);
      }
    }
  }
}
