import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingsContributionRegistry } from "@queryeer/api/settings/SettingsExtension";

const registry: SettingsContributionRegistry = {
  registerSettings: vi.fn(),
  registerAdvancedRenderer: vi.fn(),
  registerAdvancedValidator: vi.fn(),
  listSettingsContributions: () => [],
  listSettingsDefinitions: () => [],
  getAdvancedRenderer: () => undefined,
  getAdvancedValidator: () => undefined
};

/** Settings files that outlive one "app start" (a fresh copy of the settings module). */
function settingsFiles() {
  const files: Record<string, Record<string, unknown>> = {};
  let index = { version: 1, updatedAt: "now", modules: {} as Record<string, unknown> };
  return {
    files,
    appShell: {
      getSettingsIndex: async () => index,
      getSettingsModule: async ({ moduleId }: { moduleId: string }) => ({ version: 1, moduleId, updatedAt: "now", values: structuredClone(files[moduleId] ?? {}) }),
      saveSettingsIndex: async (document: typeof index) => {
        index = document;
        return { accepted: true };
      },
      saveSettingsModule: async ({ moduleId, document }: { moduleId: string; document: { values: Record<string, unknown> } }) => {
        files[moduleId] = structuredClone(document.values);
        return { accepted: true };
      },
      notifyBackendSettingsModuleChanged: async () => {}
    }
  };
}

/** One start of a version: the task registered, the start versions set, the tasks run. */
async function start(appShell: unknown, versions: { currentVersion: string; lastRecordedVersion?: string }, run: (change: unknown) => void | Promise<void>) {
  vi.resetModules();
  vi.stubGlobal("window", { appShell });
  const service = await import("./service");
  await service.initializeCoreSettingsService(registry);
  service.runCoreSettingsOncePerVersion("core.about.whatsNew", run);
  service.setStartVersions(versions);
  await service.runPendingCoreSettingsTasks();
}

describe("runCoreSettingsOncePerVersion", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("runs on a fresh install without a previous version, then once per new version with the one before", async () => {
    const store = settingsFiles();
    const run = vi.fn();

    await start(store.appShell, { currentVersion: "0.26.0" }, run);
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.26.0" }, run);
    expect(run.mock.calls).toEqual([[{ currentVersion: "0.26.0" }]]);

    // The version the task last ran for counts, not the last recorded start
    await start(store.appShell, { currentVersion: "0.28.0", lastRecordedVersion: "0.27.0" }, run);
    expect(run.mock.calls[1]).toEqual([{ previousVersion: "0.26.0", currentVersion: "0.28.0" }]);
    expect(store.files["core.settings.runperversion"]).toEqual({ "core.about.whatsNew": { ranFor: "0.28.0" } });
  });

  it("takes the last recorded start's version when the task never ran, so the first version with it sees the upgrade", async () => {
    const store = settingsFiles();
    const run = vi.fn();
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.25.0" }, run);
    expect(run).toHaveBeenCalledWith({ previousVersion: "0.25.0", currentVersion: "0.26.0" });
  });

  it("runs a task that failed again on the next start, still with the version before", async () => {
    const store = settingsFiles();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.fn(() => {
      throw new Error("the changelog can't be read");
    });
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.25.0" }, failing);
    expect(store.files["core.settings.runperversion"]).toEqual({ "core.about.whatsNew": { attempt: { version: "0.26.0", previousVersion: "0.25.0" } } });

    // That start recorded its plugin loads: the last recorded version is now this one
    const succeeding = vi.fn();
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.26.0" }, succeeding);
    expect(succeeding).toHaveBeenCalledWith({ previousVersion: "0.25.0", currentVersion: "0.26.0" });
    expect(store.files["core.settings.runperversion"]).toEqual({ "core.about.whatsNew": { ranFor: "0.26.0" } });
  });

  it("neither runs nor records for an older version, so the newer one doesn't run again", async () => {
    const store = settingsFiles();
    const run = vi.fn();
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.25.0" }, run);
    // A development run reporting the last release, sharing the installed app's data
    await start(store.appShell, { currentVersion: "0.25.0", lastRecordedVersion: "0.26.0" }, run);
    await start(store.appShell, { currentVersion: "0.26.0", lastRecordedVersion: "0.26.0" }, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.files["core.settings.runperversion"]).toEqual({ "core.about.whatsNew": { ranFor: "0.26.0" } });
  });

  it("tells when the task doesn't run on this start", async () => {
    const store = settingsFiles();
    await start(store.appShell, { currentVersion: "0.26.0" }, vi.fn());
    vi.resetModules();
    vi.stubGlobal("window", { appShell: store.appShell });
    const service = await import("./service");
    await service.initializeCoreSettingsService(registry);
    const onNotRun = vi.fn();
    const run = vi.fn();
    service.runCoreSettingsOncePerVersion("core.about.whatsNew", run, { onNotRun });
    service.setStartVersions({ currentVersion: "0.26.0" });
    await service.runPendingCoreSettingsTasks();
    expect(run).not.toHaveBeenCalled();
    expect(onNotRun).toHaveBeenCalledTimes(1);
  });

  it("doesn't run with an empty app version", async () => {
    const store = settingsFiles();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const run = vi.fn();
    await start(store.appShell, { currentVersion: "" }, run);
    expect(run).not.toHaveBeenCalled();
    expect(store.files["core.settings.runperversion"]).toBeUndefined();
  });

  it("doesn't run without the app's version", async () => {
    const store = settingsFiles();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.resetModules();
    vi.stubGlobal("window", { appShell: store.appShell });
    const service = await import("./service");
    await service.initializeCoreSettingsService(registry);
    const run = vi.fn();
    service.runCoreSettingsOncePerVersion("core.about.whatsNew", run);
    await service.runPendingCoreSettingsTasks();
    expect(run).not.toHaveBeenCalled();
  });
});
