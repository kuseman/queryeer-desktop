import type { SettingsService } from "../settings/settings-service";
import { JDBC_DRIVER_UPDATE_CHECK_SETTING_ID, LEGACY_JDBC_DRIVER_UPDATE_CHECK } from "./jdbc-driver-management-service";

/** Recorded like a `runOnce` task of the `core.jdbcdrivers` plugin */
export const UPDATE_CHECK_MIGRATION_ID = "core.jdbcdrivers/updateCheckFromJdbcModule-0.27";

type MigrationSettings = Pick<SettingsService, "hasCompletedOnce" | "readModuleValues" | "setValue" | "flushPending" | "completeOnce">;

/**
 * Until 0.27 the "Check for Database Driver Updates" setting was in the JDBC plugin's settings module. Copies a saved
 * value to `core.jdbcdrivers`, once. Awaited before the driver service starts, so a user who turned the checks off
 * gets none on the first start after the upgrade. A failure is logged and it tries again on the next start.
 */
export async function migrateJdbcDriverUpdateCheckSetting(settings: MigrationSettings): Promise<void> {
  if (settings.hasCompletedOnce(UPDATE_CHECK_MIGRATION_ID)) {
    return;
  }
  try {
    const saved = (await settings.readModuleValues(LEGACY_JDBC_DRIVER_UPDATE_CHECK.moduleId))[LEGACY_JDBC_DRIVER_UPDATE_CHECK.settingId];
    if (typeof saved === "boolean") {
      const result = await settings.setValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID, saved);
      if (!result.ok) {
        throw new Error(result.message);
      }
    }
    await settings.flushPending();
    await settings.completeOnce(UPDATE_CHECK_MIGRATION_ID);
  } catch (error) {
    console.error("[jdbc-drivers] Moving the driver update check setting failed; it runs again on the next start", error);
  }
}
