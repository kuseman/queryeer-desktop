import { describe, expect, it, vi } from "vitest";
import type { Plugin, PluginContext, PluginIdentity } from "@queryeer/api/plugin/Plugin";
import { serviceKey } from "@queryeer/api/plugin/PluginServices";
import { PluginServiceHost } from "./plugin-services";
import { PluginHost } from "./PluginHost";
import { clearConsoleLogEntries, getConsoleLogEntries } from "../../plugins/core.panel.console/console-state";

type Greeter = { greet(): string };
const GREETER = serviceKey<Greeter>("test.greeter");
// The engines' service keys, as @queryeer/jdbc-api and @queryeer/payloadbuilder-api define them; core doesn't depend on those
const JDBC_SERVICE = serviceKey<{ dialects: unknown }>("queryengine.jdbc");
const PAYLOADBUILDER_SERVICE = serviceKey<{ catalogs: unknown }>("queryengine.payloadbuilder");
const engineService = { dialects: { registerDialect: () => ({ dispose: () => undefined }) } };

const identity = (id: string): PluginIdentity => ({ id, name: id, version: "1.0.0" });

describe("PluginServiceHost", () => {
  it("gives each dependent its own instance, created once with its identity", () => {
    const host = new PluginServiceHost();
    const create = vi.fn((consumer: PluginIdentity) => ({ greet: () => `hello ${consumer.id}` }));
    host.forPlugin(identity("provider"), () => false).provide(GREETER, create);

    const a = host.forPlugin(identity("a"), (id) => id === "provider");
    const b = host.forPlugin(identity("b"), (id) => id === "provider");

    expect(a.require(GREETER).greet()).toBe("hello a");
    expect(a.get(GREETER)).toBe(a.require(GREETER));
    expect(b.get(GREETER)?.greet()).toBe("hello b");
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("finds nothing from a provider that isn't a dependency, and says so", () => {
    const host = new PluginServiceHost();
    host.forPlugin(identity("provider"), () => false).provide(GREETER, () => ({ greet: () => "hi" }));
    const stranger = host.forPlugin(identity("stranger"), () => false);

    expect(stranger.get(GREETER)).toBeUndefined();
    expect(() => stranger.require(GREETER)).toThrow(/provided by 'provider', which isn't a dependency of 'stranger'/);
  });

  it("says what to check when nothing provides the service", () => {
    const consumer = new PluginServiceHost().forPlugin(identity("consumer"), () => true);

    expect(consumer.get(GREETER)).toBeUndefined();
    expect(() => consumer.require(GREETER)).toThrow(/No plugin provides service 'test.greeter' to 'consumer'/);
  });

  it("lets a provider use its own service", () => {
    const host = new PluginServiceHost();
    const provider = host.forPlugin(identity("provider"), () => false);
    provider.provide(GREETER, () => ({ greet: () => "self" }));

    expect(provider.get(GREETER)?.greet()).toBe("self");
  });

  it("refuses a second provider of a key", () => {
    const host = new PluginServiceHost();
    host.forPlugin(identity("first"), () => false).provide(GREETER, () => ({ greet: () => "1" }));

    expect(() => host.forPlugin(identity("second"), () => false).provide(GREETER, () => ({ greet: () => "2" }))).toThrow(
      "Service 'test.greeter' is already provided by 'first', so 'second' can't provide it"
    );
  });

  it("withdraws a disposed service from later lookups, and lets another plugin provide it", () => {
    const host = new PluginServiceHost();
    const registration = host.forPlugin(identity("first"), () => false).provide(GREETER, () => ({ greet: () => "1" }));
    const consumer = host.forPlugin(identity("consumer"), () => true);
    const kept = consumer.require(GREETER);

    registration.dispose();
    expect(host.forPlugin(identity("late"), () => true).get(GREETER)).toBeUndefined();
    expect(kept.greet()).toBe("1");

    host.forPlugin(identity("second"), () => false).provide(GREETER, () => ({ greet: () => "2" }));
    registration.dispose();
    expect(host.forPlugin(identity("other"), () => true).get(GREETER)?.greet()).toBe("2");
  });
});

describe("PluginServiceHost when create fails", () => {
  it("names the provider when create throws, and tries again on the next lookup", () => {
    const host = new PluginServiceHost();
    let fail = true;
    host.forPlugin(identity("provider"), () => false).provide(GREETER, () => {
      if (fail) {
        throw new Error("boom");
      }
      return { greet: () => "ok" };
    });
    const consumer = host.forPlugin(identity("consumer"), () => true);

    expect(() => consumer.get(GREETER)).toThrow("Plugin 'provider' failed to create service 'test.greeter' for 'consumer': boom");
    fail = false;
    expect(consumer.require(GREETER).greet()).toBe("ok");
  });

  it("says the provider created nothing, not that it isn't a dependency", () => {
    const host = new PluginServiceHost();
    host.forPlugin(identity("provider"), () => false).provide(GREETER, () => undefined as unknown as Greeter);
    const consumer = host.forPlugin(identity("consumer"), () => true);

    expect(consumer.get(GREETER)).toBeUndefined();
    expect(() => consumer.require(GREETER)).toThrow("Plugin 'provider' provides service 'test.greeter', but created none for 'consumer'.");
  });
});

describe("PluginHost services", () => {
  it("withdraws the services of a plugin whose activate throws, so another plugin can provide them", async () => {
    const host = new PluginHost({
      fileWatcher: { watch: async () => ({ subscriptionId: "test", unsubscribe: async () => {} }), mutePath: async () => {} }
    });
    let provided: string | undefined;
    host.register({
      manifest: { id: "broken", name: "broken", version: "1.0.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(GREETER, () => ({ greet: () => "broken" }));
        throw new Error("fails after providing");
      }
    });
    host.register({
      manifest: { id: "replacement", name: "replacement", version: "1.0.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(GREETER, () => ({ greet: () => "replacement" }));
        provided = context.services.get(GREETER)?.greet();
      }
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await host.start();

    expect(provided).toBe("replacement");
    expect(host.getPluginProblems()).toEqual([{ pluginId: "broken", state: "failed", message: "fails after providing" }]);
  });

  const fileWatcher = {
    watch: async () => ({ subscriptionId: "test", unsubscribe: async () => {} }),
    mutePath: async () => {}
  };

  it("reaches a service only through a declared dependency, required or optional and active", async () => {
    const host = new PluginHost({ fileWatcher });
    const seen: Record<string, string | undefined> = {};
    const consumer = (id: string, dependencies: Plugin["manifest"]["dependencies"]): Plugin => ({
      manifest: { id, name: id, version: "1.0.0", kind: "feature", dependencies },
      activate: (context: PluginContext) => {
        seen[id] = context.services.get(GREETER)?.greet();
      }
    });
    // Registered first, so only the dependency orders the provider before them
    host.register(consumer("required", ["provider"]));
    host.register(consumer("optional", [{ id: "provider", optional: true }]));
    host.register(consumer("undeclared", []));
    host.register({
      manifest: { id: "provider", name: "provider", version: "1.0.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(GREETER, (who) => ({ greet: () => `hello ${who.id}` }));
      }
    });

    await host.start();

    expect(seen).toEqual({ required: "hello required", optional: "hello optional", undeclared: undefined });
  });

  it("lets a plugin released before the move reach the engine plugin's service and ask for it by its old id", async () => {
    const host = new PluginHost({ fileWatcher });
    let dialects: unknown;
    let active: boolean[] = [];
    host.register({
      manifest: { id: "com.queryeer.jdbc.mysql", name: "mysql", version: "0.3.0", kind: "feature", dependencies: ["core.queryengine.jdbc"] },
      activate: (context) => {
        dialects = context.services.require(JDBC_SERVICE).dialects;
        active = [context.isDependencyActive("core.queryengine.jdbc"), context.isDependencyActive("queryengine.jdbc")];
      }
    });
    host.register({
      manifest: { id: "queryengine.jdbc", name: "JDBC", version: "0.28.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(JDBC_SERVICE, () => engineService);
      }
    });

    await host.start();

    expect(dialects).toHaveProperty("registerDialect");
    expect(active).toEqual([true, true]);
  });

  it("lets a plugin declare the new id while the engine is still built in", async () => {
    const host = new PluginHost({ fileWatcher });
    let dialects: unknown;
    let active: boolean[] = [];
    host.register({
      manifest: { id: "dialect", name: "dialect", version: "1.0.0", kind: "feature", dependencies: ["queryengine.jdbc"] },
      activate: (context) => {
        dialects = context.services.require(JDBC_SERVICE).dialects;
        active = [context.isDependencyActive("queryengine.jdbc"), context.isDependencyActive("core.queryengine.jdbc")];
      }
    });
    host.register({
      manifest: { id: "core.queryengine.jdbc", name: "JDBC", version: "0.28.0", kind: "core" },
      activate: (context) => {
        context.services.provide(JDBC_SERVICE, () => engineService);
      }
    });

    await host.start();

    expect(dialects).toHaveProperty("registerDialect");
    expect(active).toEqual([true, true]);
  });

  it("keeps the removed engine members for plugins built against an older API, through the engines' services", async () => {
    const host = new PluginHost({ fileWatcher });
    const dialects = { registerDialect: () => ({ dispose: () => undefined }) };
    const catalogs = { registerContribution: () => ({ dispose: () => undefined }) };
    const read: Record<string, unknown[]> = {};
    clearConsoleLogEntries();
    const oldPlugin = (id: string, dependencies: string[]): Plugin => ({
      manifest: { id, name: id, version: "0.1.0", kind: "feature", dependencies },
      activate: (context) => {
        const old = context as unknown as Record<string, unknown>;
        read[id] = [old.jdbcDialects, old.jdbcDialects, old.payloadbuilderCatalog];
        // Spreading the context doesn't read them
        expect(Object.keys({ ...context })).not.toContain("jdbcDialects");
      }
    });
    host.register(oldPlugin("old.dialect", ["core.queryengine.jdbc", "core.queryengine.payloadbuilder"]));
    host.register(oldPlugin("old.unrelated", []));
    host.register({
      manifest: { id: "queryengine.jdbc", name: "JDBC", version: "0.28.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(JDBC_SERVICE, () => ({ dialects }));
      }
    });
    host.register({
      manifest: { id: "queryengine.payloadbuilder", name: "Payloadbuilder", version: "0.28.0", kind: "feature" },
      activate: (context) => {
        context.services.provide(PAYLOADBUILDER_SERVICE, () => ({ catalogs }));
      }
    });

    await host.start();

    expect(read["old.dialect"]).toEqual([dialects, dialects, catalogs]);
    expect(read["old.unrelated"]).toEqual([undefined, undefined, undefined]);
    // In the Console panel, once per member and plugin, with the replacement
    const warnings = getConsoleLogEntries().filter((entry) => entry.level === "warn");
    const dialectWarnings = warnings.filter((entry) => entry.source === "old.dialect" && entry.message.includes("context.jdbcDialects"));
    expect(dialectWarnings).toHaveLength(1);
    expect(dialectWarnings[0].message).toContain("context.services.require(JDBC_SERVICE).dialects");
    expect(warnings.some((entry) => entry.source === "old.unrelated" && entry.message.includes("isn't a dependency"))).toBe(true);
  });
});
