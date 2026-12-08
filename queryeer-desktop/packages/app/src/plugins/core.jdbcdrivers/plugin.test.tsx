import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { coreJdbcDriversPlugin } from "./plugin";

function createContext() {
  return {
    settings: {
      registerSettings: vi.fn((_contribution: unknown) => ({ dispose: vi.fn() })),
      registerAdvancedRenderer: vi.fn((_renderer: unknown) => ({ dispose: vi.fn() }))
    }
  };
}

describe("core.jdbcdrivers plugin", () => {
  it("registers the driver settings in its own module, in the SQL Databases section", () => {
    const context = createContext();

    void coreJdbcDriversPlugin.activate(context as unknown as PluginContext);

    const contribution = vi.mocked(context.settings.registerSettings).mock.calls[0][0] as unknown as {
      moduleId: string;
      settings: { id: string; moduleId: string; sectionPath?: string[]; advanced?: { rendererId: string } }[];
    };
    expect(contribution.moduleId).toBe("core.jdbcdrivers");
    expect(contribution.settings.map((setting) => setting.id)).toEqual(["core.jdbcdrivers.drivers", "core.jdbcdrivers.updateCheck.enabled"]);
    for (const setting of contribution.settings) {
      expect(setting.moduleId).toBe("core.jdbcdrivers");
      expect(setting.sectionPath).toEqual(["Query Engine", "SQL Databases", "Drivers"]);
    }
    const renderer = vi.mocked(context.settings.registerAdvancedRenderer).mock.calls[0][0] as unknown as { id: string };
    expect(contribution.settings[0].advanced?.rendererId).toBe(renderer.id);
  });
});
