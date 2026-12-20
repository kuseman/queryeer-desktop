import { describe, expect, it, vi } from "vitest";
import type { JdbcManagedDriverContribution } from "@queryeer/api/queryengine/JdbcDriverExtension";
import { getJdbcDriverManagementService } from "../jdbc-drivers/jdbc-driver-management-service";
import { JdbcDriverRegistryHost } from "./jdbc-driver-registry";

const postgresDriver: JdbcManagedDriverContribution = {
  dialectId: "postgres",
  displayName: "PostgreSQL JDBC Driver",
  groupId: "org.postgresql",
  artifactId: "postgresql",
  driverClassName: "org.postgresql.Driver"
};

describe("JdbcDriverRegistryHost", () => {
  it("opens the folder of drivers placed by hand, in the app data directory", async () => {
    const openPath = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("window", { appShell: { getAppDir: async () => "/home/user/.queryeer", openPath } });
    try {
      await new JdbcDriverRegistryHost().createRegistry("plugin").openSharedDriverFolder?.();

      expect(openPath).toHaveBeenCalledWith("file:///home/user/.queryeer/libShared");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("removes a disposed driver and notifies, unless a later registration replaced it", () => {
    const host = new JdbcDriverRegistryHost();
    const subscriber = vi.fn();
    host.subscribe(subscriber);
    const registry = host.createRegistry("plugin.postgres");

    const first = registry.registerDriver(postgresDriver);
    const second = registry.registerDriver({ ...postgresDriver, displayName: "Replaced" });
    first.dispose();
    expect(host.getDriver("postgres")?.displayName).toBe("Replaced");

    second.dispose();
    second.dispose();
    expect(host.listDrivers()).toEqual([]);
    // Two registrations and one removal
    expect(subscriber).toHaveBeenCalledTimes(3);
    expect(subscriber).toHaveBeenLastCalledWith([]);
  });

  it("stores typed contributions with the registry owner", () => {
    const host = new JdbcDriverRegistryHost();

    host.createRegistry("plugin.postgres").registerDriver(postgresDriver);

    expect(host.listDrivers()).toEqual([{ ...postgresDriver, ownerPluginId: "plugin.postgres" }]);
    expect(host.getDriver("postgres")).toEqual({ ...postgresDriver, ownerPluginId: "plugin.postgres" });
  });

  it("preserves typed companion artifact declarations", () => {
    const host = new JdbcDriverRegistryHost();
    const companion = {
      id: "native-auth",
      displayName: "Windows Native Authentication",
      kind: "nativeLibrary" as const,
      platforms: [{ os: "windows" as const, arch: "x64" as const }],
      source: {
        type: "githubReleaseArchive" as const,
        repository: "microsoft/mssql-jdbc" as const,
        releaseTagTemplate: "v{releaseVersion}",
        assetName: "mssql-jdbc_auth.zip",
        driverVersionToReleaseVersion: { pattern: "\\.jre11$", replacement: "" },
        archiveEntryTemplate: "{arch}/mssql-jdbc_auth-{releaseVersion}.{arch}.dll"
      },
      targetDirectory: "libNative" as const,
      expectedFileExtension: ".dll" as const
    };

    host.createRegistry("plugin.sqlserver").registerDriver({ ...postgresDriver, dialectId: "sqlserver", companionArtifacts: [companion] });

    expect(host.getDriver("sqlserver")?.companionArtifacts).toEqual([companion]);
  });

  it("does not trust owner data passed at runtime", () => {
    const host = new JdbcDriverRegistryHost();
    const contribution = { ...postgresDriver, ownerPluginId: "spoofed.plugin" };

    host.createRegistry("activating.plugin").registerDriver(contribution);

    expect(host.getDriver("postgres")?.ownerPluginId).toBe("activating.plugin");
  });

  it("notifies subscribers and supports unsubscribe", () => {
    const host = new JdbcDriverRegistryHost();
    const subscriber = vi.fn();
    const subscription = host.subscribe(subscriber);

    host.createRegistry("plugin.postgres").registerDriver(postgresDriver);
    subscription.dispose();
    host.createRegistry("plugin.sqlite").registerDriver({
      ...postgresDriver,
      dialectId: "sqlite",
      displayName: "SQLite JDBC Driver"
    });

    expect(subscriber).toHaveBeenCalledOnce();
    expect(subscriber).toHaveBeenCalledWith([{ ...postgresDriver, ownerPluginId: "plugin.postgres" }]);
  });

  it("rejects a duplicate dialect from another plugin", () => {
    const host = new JdbcDriverRegistryHost();
    host.createRegistry("plugin.one").registerDriver(postgresDriver);

    expect(() => host.createRegistry("plugin.two").registerDriver(postgresDriver))
      .toThrow("already registered by 'plugin.one'");
  });

  describe("driver states, from core's driver management", () => {
    it("answers unmanaged and opens nothing before driver management started", async () => {
      getJdbcDriverManagementService().reset();
      const registry = new JdbcDriverRegistryHost().createRegistry("plugin.postgres");

      expect(registry.getDriverState("postgres")).toBe("unmanaged");
      expect(() => registry.openDriverSettings()).not.toThrow();
      registry.offerInstall("postgres");
      await expect(registry.installDriver("postgres")).rejects.toThrow("not initialized");
    });

    it("subscribes the same listener twice as two subscriptions, each disposed on its own", () => {
      const registry = new JdbcDriverRegistryHost().createRegistry("plugin.postgres");
      const listener = vi.fn();
      const first = registry.subscribeToDriverStates(listener);
      const second = registry.subscribeToDriverStates(listener);

      // A reset tells the subscribers
      getJdbcDriverManagementService().reset();
      expect(listener).toHaveBeenCalledTimes(2);

      first.dispose();
      getJdbcDriverManagementService().reset();
      expect(listener).toHaveBeenCalledTimes(3);

      second.dispose();
      getJdbcDriverManagementService().reset();
      expect(listener).toHaveBeenCalledTimes(3);
    });
  });
});
