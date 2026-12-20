import { describe, expect, it } from "vitest";
import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { PluginManifest } from "@queryeer/api/plugin/PluginManifest";
import { MOVED_PLUGIN_IDS, movedPluginIdVariants, planActivation, resolveDependencyId } from "./PluginValidation";

function plugin(id: string, extra: Partial<PluginManifest> = {}): Plugin {
  return { manifest: { id, name: id, version: "1.0.0", kind: "feature", ...extra }, activate: () => {} };
}

const order = (plugins: Plugin[]) => planActivation(plugins).order.map((entry) => entry.manifest.id);

describe("moved plugin ids", () => {
  it("resolves an old engine id to the plugin that took it over, only when no plugin has the old id", () => {
    expect(resolveDependencyId("core.queryengine.jdbc", new Set(["queryengine.jdbc"]))).toBe("queryengine.jdbc");
    // Still built in: the old id is kept
    expect(resolveDependencyId("core.queryengine.jdbc", new Set(["core.queryengine.jdbc", "queryengine.jdbc"])))
      .toBe("core.queryengine.jdbc");
    // Neither there: unchanged, so the plugin is skipped with the id it declared
    expect(resolveDependencyId("core.queryengine.jdbc", new Set())).toBe("core.queryengine.jdbc");
    expect(resolveDependencyId("other", new Set(["queryengine.jdbc"]))).toBe("other");
    expect(MOVED_PLUGIN_IDS["core.queryengine.payloadbuilder.filesystem"]).toBe("queryengine.payloadbuilder");
  });

  it("lists a moved plugin's other ids, for isDependencyActive", () => {
    expect(movedPluginIdVariants("queryengine.payloadbuilder")).toEqual([
      "queryengine.payloadbuilder",
      "core.queryengine.payloadbuilder",
      "core.queryengine.payloadbuilder.filesystem",
      "core.queryengine.payloadbuilder.http"
    ]);
    expect(movedPluginIdVariants("core.queryengine.payloadbuilder.http")).toContain("core.queryengine.payloadbuilder.filesystem");
    expect(movedPluginIdVariants("other")).toEqual(["other"]);
  });

  it("resolves a new id to the built-in while the engines are still in core, without a warning", () => {
    expect(resolveDependencyId("queryengine.jdbc", new Set(["core.queryengine.payloadbuilder.jdbc", "core.queryengine.jdbc"])))
      .toBe("core.queryengine.jdbc");
    expect(resolveDependencyId("queryengine.payloadbuilder", new Set(["core.queryengine.payloadbuilder"])))
      .toBe("core.queryengine.payloadbuilder");

    const plan = planActivation([plugin("dialect", { dependencies: ["queryengine.jdbc"] }), plugin("core.queryengine.jdbc")]);
    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["core.queryengine.jdbc", "dialect"]);
    expect(plan.warnings.get("dialect")).toBeUndefined();
  });

  it("activates a plugin released before the move after the engine plugin, with a warning", () => {
    const plan = planActivation([
      plugin("com.queryeer.jdbc.mysql", { dependencies: ["core.queryengine.jdbc"] }),
      plugin("queryengine.jdbc")
    ]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["queryengine.jdbc", "com.queryeer.jdbc.mysql"]);
    expect(plan.skipped.size).toBe(0);
    expect(plan.dependencies.get("com.queryeer.jdbc.mysql")).toEqual(new Set(["queryengine.jdbc"]));
    expect(plan.warnings.get("com.queryeer.jdbc.mysql")).toEqual([
      "Depends on core.queryengine.jdbc, which is now queryengine.jdbc: declare queryengine.jdbc instead"
    ]);
  });

  it("merges old ids of one successor into one dependency, required if either was", () => {
    const plan = planActivation([
      plugin("catalog", {
        dependencies: [{ id: "core.queryengine.payloadbuilder", optional: true }, "core.queryengine.payloadbuilder.filesystem"]
      }),
      plugin("queryengine.payloadbuilder")
    ]);

    expect(plan.requiredDependencies.get("catalog")).toEqual(["queryengine.payloadbuilder"]);
  });

  it("uses an optional old id when the successor is there, and skips a required one when neither is", () => {
    const plan = planActivation([
      plugin("catalog", { dependencies: [{ id: "core.queryengine.payloadbuilder", optional: true }] }),
      plugin("dialect", { dependencies: ["core.queryengine.jdbc"] }),
      plugin("queryengine.payloadbuilder")
    ]);

    expect(plan.dependencies.get("catalog")).toEqual(new Set(["queryengine.payloadbuilder"]));
    expect(plan.skipped.get("dialect")).toBe("Missing dependency: core.queryengine.jdbc");
  });
});

describe("planActivation", () => {
  it("orders by dependencies, in registration order otherwise", () => {
    expect(order([plugin("b", { dependencies: ["a"] }), plugin("a"), plugin("c")])).toEqual(["a", "c", "b"]);
  });

  it("skips a plugin with a missing required dependency, and the plugins that need it, without stopping the others", () => {
    const plan = planActivation([plugin("a", { dependencies: ["missing"] }), plugin("b", { dependencies: ["a"] }), plugin("c")]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["c"]);
    expect(plan.skipped.get("a")).toBe("Missing dependency: missing");
    expect(plan.skipped.get("b")).toBe("Dependency a was skipped");
  });

  it("skips a plugin whose required capability no remaining plugin provides", () => {
    const plan = planActivation([
      plugin("provider", { dependencies: ["missing"], providesCapabilities: ["cap"] }),
      plugin("consumer", { requiredCapabilities: ["cap"] })
    ]);

    expect(plan.order).toEqual([]);
    expect(plan.skipped.get("consumer")).toBe("Requires missing capability 'cap'");
  });

  it("skips the plugins in a required dependency cycle, and only them", () => {
    const plan = planActivation([plugin("a", { dependencies: ["b"] }), plugin("b", { dependencies: ["a"] }), plugin("c")]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["c"]);
    expect(plan.skipped.get("a")).toMatch(/^Dependency cycle: /);
    expect(plan.skipped.get("b")).toMatch(/^Dependency cycle: /);
  });

  it("treats an optional flag that isn't a boolean as an invalid entry", () => {
    const plan = planActivation([plugin("a", { dependencies: [{ id: "b", optional: "yes" as unknown as boolean }] }), plugin("b")]);

    expect(plan.skipped.get("a")).toMatch(/invalid dependency entry/);
  });

  it("skips a plugin with an invalid dependency entry", () => {
    const plan = planActivation([plugin("a", { dependencies: [{ id: "" }] }), plugin("b")]);

    expect(plan.skipped.get("a")).toMatch(/invalid dependency entry/);
    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["b"]);
  });

  it("uses an optional dependency that is there, and orders after it", () => {
    const plan = planActivation([plugin("mongo", { dependencies: [{ id: "pb", optional: true }] }), plugin("pb")]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["pb", "mongo"]);
    expect([...(plan.dependencies.get("mongo") ?? [])]).toEqual(["pb"]);
    expect(plan.requiredDependencies.get("mongo")).toEqual([]);
  });

  it("activates a plugin whose optional dependency is missing or skipped, without it", () => {
    const plan = planActivation([
      plugin("mongo", { dependencies: [{ id: "pb", optional: true }, { id: "kafka", optional: true }] }),
      plugin("kafka", { dependencies: ["missing"] })
    ]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["mongo"]);
    expect([...(plan.dependencies.get("mongo") ?? [])]).toEqual([]);
    expect(plan.skipped.has("mongo")).toBe(false);
  });

  it("drops an optional dependency that would close a cycle, keeping the required one", () => {
    const plan = planActivation([plugin("a", { dependencies: ["b"] }), plugin("b", { dependencies: [{ id: "a", optional: true }] })]);

    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["b", "a"]);
    expect(plan.warnings.get("b")).toEqual(["Optional dependency a not used: it would close a dependency cycle"]);
    expect([...(plan.dependencies.get("a") ?? [])]).toEqual(["b"]);
  });

  it("keeps optional dependencies that are not on a cycle", () => {
    // c -> a is optional but on no cycle; a <-> b is a cycle of optional edges
    const plan = planActivation([
      plugin("a", { dependencies: [{ id: "b", optional: true }] }),
      plugin("b", { dependencies: [{ id: "a", optional: true }] }),
      plugin("c", { dependencies: [{ id: "a", optional: true }] })
    ]);

    expect([...(plan.dependencies.get("c") ?? [])]).toEqual(["a"]);
    expect(plan.warnings.has("c")).toBe(false);
    expect(plan.order.map((entry) => entry.manifest.id)).toEqual(["a", "b", "c"]);
  });
});
