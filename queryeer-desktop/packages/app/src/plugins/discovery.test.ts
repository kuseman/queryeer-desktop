import { describe, expect, it } from "vitest";
import { discoverPluginModules, loadsBuiltinPlugin, UNFINISHED_BUILTIN_PLUGINS } from "./discovery";

describe("built-in plugin discovery", () => {
  it("leaves out unfinished plugins unless opted in", () => {
    expect(UNFINISHED_BUILTIN_PLUGINS).toContain("core.flow");
    expect(loadsBuiltinPlugin("core.flow", [])).toBe(false);
    expect(loadsBuiltinPlugin("core.flow", ["core.flow"])).toBe(true);
    expect(loadsBuiltinPlugin("core.files", [])).toBe(true);
  });

  it("doesn't load Flow, and every built-in that loads has its required dependencies", async () => {
    const { manifests } = await discoverPluginModules();
    const ids = new Set(manifests.map((manifest) => manifest.id));
    expect(ids.has("core.flow")).toBe(false);
    expect(ids.has("core.queryengine.jdbc")).toBe(true);
    for (const manifest of manifests) {
      for (const dependency of manifest.dependencies ?? []) {
        const id = typeof dependency === "string" ? dependency : (dependency as { id: string }).id;
        const optional = typeof dependency === "object" && (dependency as { optional?: boolean }).optional === true;
        if (!optional) {
          expect(ids.has(id), `${manifest.id} needs ${id}`).toBe(true);
        }
      }
    }
  });
});
