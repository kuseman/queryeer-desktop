import type { Plugin } from "@queryeer/api/plugin/Plugin";
import {
  JDBC_DRIVERS_SETTING_ID,
  JDBC_DRIVERS_SETTINGS_MODULE_ID,
  JDBC_DRIVER_UPDATE_CHECK_SETTING_ID
} from "../../renderer/jdbc-drivers/jdbc-driver-management-service";
import { JdbcDriversSettingsEditor } from "./JdbcDriversSettingsEditor";

const DRIVERS_RENDERER_ID = "core.jdbcdrivers.drivers.renderer";

/**
 * The Database Drivers settings. Driver management is core's (`renderer/jdbc-drivers`, started from bootstrap), for
 * every plugin that registers a driver with `context.jdbcDrivers`; until 0.27 the JDBC plugin registered these settings.
 */
export const coreJdbcDriversPlugin: Plugin = {
  manifest: {
    id: "core.jdbcdrivers",
    name: "Core JDBC Drivers",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.settings"],
    description: "Database driver settings: inspect, install, update and remove JDBC drivers"
  },
  activate: (context) => {
    context.settings.registerAdvancedRenderer({
      id: DRIVERS_RENDERER_ID,
      render: ({ readonly }) => <JdbcDriversSettingsEditor readonly={readonly} />
    });

    context.settings.registerSettings({
      moduleId: JDBC_DRIVERS_SETTINGS_MODULE_ID,
      title: "Database Drivers",
      order: 33,
      settings: [
        {
          id: JDBC_DRIVERS_SETTING_ID,
          moduleId: JDBC_DRIVERS_SETTINGS_MODULE_ID,
          title: "Database Drivers",
          description: "Inspect, install, update, and remove database driver files.",
          sectionPath: ["Query Engine", "SQL Databases", "Drivers"],
          tags: ["jdbc", "driver", "update", "install"],
          type: "json",
          defaultValue: [],
          advanced: { rendererId: DRIVERS_RENDERER_ID }
        },
        {
          id: JDBC_DRIVER_UPDATE_CHECK_SETTING_ID,
          moduleId: JDBC_DRIVERS_SETTINGS_MODULE_ID,
          title: "Check for Database Driver Updates",
          description: "Check for database driver updates at startup and every 24 hours.",
          sectionPath: ["Query Engine", "SQL Databases", "Drivers"],
          tags: ["jdbc", "driver", "updates"],
          type: "boolean",
          defaultValue: true
        }
      ]
    });
  }
};
