import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { SettingsModuleDocument } from "@queryeer/api/settings/SettingsDocuments";
import { ExtensionRegistry } from "../../core/plugin-runtime/ExtensionRegistry";
import { coreJdbcDriversPlugin } from "../../plugins/core.jdbcdrivers/plugin";
import { RUN_ONCE_MODULE_ID, SettingsService } from "../settings/settings-service";
import { JDBC_DRIVER_UPDATE_CHECK_SETTING_ID } from "./jdbc-driver-management-service";
import { migrateJdbcDriverUpdateCheckSetting, UPDATE_CHECK_MIGRATION_ID } from "./jdbc-driver-settings-migration";

function fakeSettings(options: { completed?: boolean; legacyValues?: Record<string, unknown>; setOk?: boolean } = {}) {
  return {
    hasCompletedOnce: vi.fn(() => options.completed === true),
    readModuleValues: vi.fn(async () => options.legacyValues ?? {}),
    setValue: vi.fn(async () => (options.setOk === false ? { ok: false as const, message: "invalid" } : { ok: true as const })),
    flushPending: vi.fn(async () => undefined),
    completeOnce: vi.fn(async () => undefined)
  };
}

describe("migrateJdbcDriverUpdateCheckSetting", () => {
  it("copies a saved value from the JDBC module and records the migration", async () => {
    const settings = fakeSettings({ legacyValues: { "core.queryengine.jdbc.driverUpdateCheck.enabled": false } });

    await migrateJdbcDriverUpdateCheckSetting(settings);

    expect(settings.readModuleValues).toHaveBeenCalledWith("core.queryengine.jdbc");
    expect(settings.setValue).toHaveBeenCalledWith(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID, false);
    expect(settings.completeOnce).toHaveBeenCalledWith(UPDATE_CHECK_MIGRATION_ID);
    expect(settings.flushPending.mock.invocationCallOrder[0]).toBeLessThan(settings.completeOnce.mock.invocationCallOrder[0]);
  });

  it("only records the migration when nothing was saved", async () => {
    const settings = fakeSettings();

    await migrateJdbcDriverUpdateCheckSetting(settings);

    expect(settings.setValue).not.toHaveBeenCalled();
    expect(settings.completeOnce).toHaveBeenCalledWith(UPDATE_CHECK_MIGRATION_ID);
  });

  it("does nothing once it has run", async () => {
    const settings = fakeSettings({ completed: true, legacyValues: { "core.queryengine.jdbc.driverUpdateCheck.enabled": false } });

    await migrateJdbcDriverUpdateCheckSetting(settings);

    expect(settings.readModuleValues).not.toHaveBeenCalled();
    expect(settings.completeOnce).not.toHaveBeenCalled();
  });

  it("isn't recorded when the old module can't be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const settings = fakeSettings();
    settings.readModuleValues.mockRejectedValue(new Error("unreadable"));

    await migrateJdbcDriverUpdateCheckSetting(settings);

    expect(settings.completeOnce).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("moves a saved value into core.jdbcdrivers through the real settings service", async () => {
    const registry = new ExtensionRegistry().createSettingsRegistry();
    // The JDBC plugin's module, still registered, and the drivers plugin's
    registry.registerSettings({
      moduleId: "core.queryengine.jdbc",
      title: "SQL Databases",
      settings: [{ id: "core.queryengine.jdbc.connections", moduleId: "core.queryengine.jdbc", title: "Connections", sectionPath: ["SQL"], type: "json", defaultValue: [] }]
    });
    void coreJdbcDriversPlugin.activate({ settings: registry } as unknown as PluginContext);
    const stored = new Map<string, SettingsModuleDocument>([
      ["core.queryengine.jdbc", { version: 4, moduleId: "core.queryengine.jdbc", updatedAt: "then", values: { "core.queryengine.jdbc.driverUpdateCheck.enabled": false } }]
    ]);
    const service = new SettingsService({
      registry,
      bridge: {
        getSettingsIndex: async () => ({
          version: 1,
          updatedAt: "then",
          modules: { "core.queryengine.jdbc": { file: "core.queryengine.jdbc.json", version: 4, updatedAt: "then" } }
        }),
        getSettingsModule: async ({ moduleId }) => stored.get(moduleId) ?? { version: 1, moduleId, updatedAt: "then", values: {} },
        saveSettingsIndex: async () => ({ accepted: true }),
        saveSettingsModule: async ({ moduleId, document }) => {
          stored.set(moduleId, structuredClone(document));
          return { accepted: true };
        }
      }
    });
    await service.initialize();
    expect(service.getValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID)).toBe(true);

    await migrateJdbcDriverUpdateCheckSetting(service);

    expect(service.getValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID)).toBe(false);
    expect(stored.get("core.jdbcdrivers")?.values).toEqual({ [JDBC_DRIVER_UPDATE_CHECK_SETTING_ID]: false });
    expect(Object.keys(stored.get(RUN_ONCE_MODULE_ID)?.values ?? {})).toEqual([UPDATE_CHECK_MIGRATION_ID]);
    service.dispose();
  });

  it("isn't recorded when the value can't be set, so it runs again on the next start", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const settings = fakeSettings({ legacyValues: { "core.queryengine.jdbc.driverUpdateCheck.enabled": false }, setOk: false });

    await migrateJdbcDriverUpdateCheckSetting(settings);

    expect(settings.completeOnce).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
