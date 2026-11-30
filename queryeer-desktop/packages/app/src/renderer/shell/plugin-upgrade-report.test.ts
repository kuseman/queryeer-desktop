import { describe, expect, it, vi } from "vitest";
import type { BackendGatewayStatus } from "@queryeer/api/backend";
import type { PluginDiagnostics } from "../../core/plugin-runtime/PluginDiagnostics";
import { createPluginToastGate, describeUpgradeReport, observePluginLoads, watchPluginUpgrade } from "./plugin-upgrade-report";

const diagnostics: PluginDiagnostics = {
  discoveredManifestIds: ["active", "skipped", "inactive"],
  activationOrder: ["active"],
  providedCapabilities: [],
  pluginManifests: [],
  pluginProblems: [
    { pluginId: "skipped", state: "skipped", message: "Missing dependency: core.queryengine.jdbc" },
    { pluginId: "active", state: "warning", message: "Slow to activate" }
  ],
  externalLoadErrors: [{ pluginId: "incompatible", modulePath: "/p/index.js", message: "Needs Queryeer >=0.25.0, but this is 0.24.0", skipped: true }]
};

describe("observePluginLoads", () => {
  it("combines the frontends the host activated with the backend's statuses", () => {
    const observed = observePluginLoads(diagnostics, [
      { pluginId: "active", state: "activated" },
      { pluginId: "backend-only", state: "failed", reason: "Needs Java 26, but Queryeer's backend runs on Java 25" },
      { pluginId: "loaded-only", state: "loaded" }
    ]);

    expect(observed).toEqual([
      { pluginId: "active", frontend: { loaded: true }, backend: { loaded: true } },
      { pluginId: "skipped", frontend: { loaded: false, reason: "Missing dependency: core.queryengine.jdbc" } },
      { pluginId: "inactive", frontend: { loaded: false, reason: "Its frontend wasn't activated" } },
      { pluginId: "incompatible", frontend: { loaded: false, reason: "Needs Queryeer >=0.25.0, but this is 0.24.0" } },
      { pluginId: "backend-only", backend: { loaded: false, reason: "Needs Java 26, but Queryeer's backend runs on Java 25" } },
      { pluginId: "loaded-only", backend: { loaded: false, reason: "Its backend is loaded" } }
    ]);
  });
});

describe("describeUpgradeReport", () => {
  it("names the versions and each plugin with its reason", () => {
    const open = vi.fn();
    const notification = describeUpgradeReport(
      {
        appVersion: "0.25.0",
        previousVersion: "0.24.0",
        plugins: [
          { pluginId: "com.example.one", name: "One", reason: "Needs Java 26" },
          { pluginId: "com.example.two", reason: "Its bundled version 1.0.0 wasn't installed: broken" }
        ]
      },
      open
    );

    expect(notification).toMatchObject({
      title: "After updating from Queryeer 0.24.0 to 0.25.0, 2 plugins need attention",
      message: "One (com.example.one): Needs Java 26\ncom.example.two: Its bundled version 1.0.0 wasn't installed: broken",
      severity: "warning"
    });
    notification.actions?.[0].run();
    expect(open).toHaveBeenCalled();
    expect(describeUpgradeReport({ appVersion: "0.24.0", plugins: [{ pluginId: "x", reason: "r" }] }, open).title).toBe("After updating to Queryeer 0.24.0, a plugin needs attention");
  });
});

describe("watchPluginUpgrade", () => {
  const withRuntime: BackendGatewayStatus = {
    state: "ready",
    runtimeStatus: { startedAt: "t1", pluginStatuses: [{ pluginId: "a", state: "activated" }] }
  } as unknown as BackendGatewayStatus;

  it("records once the backend has reported its plugins, and notifies about a report", async () => {
    let listener: ((status: BackendGatewayStatus) => void) | undefined;
    const recordPluginLoads = vi.fn(async () => ({ appVersion: "0.25.0", plugins: [{ pluginId: "a", reason: "r" }] }));
    const notify = vi.fn();
    watchPluginUpgrade({
      getStatus: async () => ({ state: "starting" }) as unknown as BackendGatewayStatus,
      onStatusChanged: (next) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
      getDiagnostics: () => diagnostics,
      recordPluginLoads,
      notify,
      openObservability: vi.fn()
    });
    await Promise.resolve();
    expect(recordPluginLoads).not.toHaveBeenCalled();

    listener?.(withRuntime);
    listener?.(withRuntime);
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));

    expect(recordPluginLoads).toHaveBeenCalledTimes(1);
    expect(listener).toBeUndefined();
  });

  it("doesn't notify about a report shown another way, e.g. in What's New, and does when it isn't", async () => {
    for (const [shown, notifications] of [[true, 0], [false, 1]] as const) {
      const notify = vi.fn();
      const showInstead = vi.fn(async () => shown);
      watchPluginUpgrade({
        getStatus: async () => withRuntime,
        onStatusChanged: () => () => undefined,
        getDiagnostics: () => diagnostics,
        recordPluginLoads: async () => ({ appVersion: "0.26.0", plugins: [{ pluginId: "a", reason: "r" }] }),
        notify,
        showInstead,
        openObservability: vi.fn()
      });
      await vi.waitFor(() => expect(showInstead).toHaveBeenCalledTimes(1));
      await Promise.resolve();
      await Promise.resolve();
      expect(notify).toHaveBeenCalledTimes(notifications);
    }
  });

  it("doesn't notify when there is nothing to report", async () => {
    const recordPluginLoads = vi.fn(async () => null);
    const notify = vi.fn();
    watchPluginUpgrade({
      getStatus: async () => withRuntime,
      onStatusChanged: () => () => undefined,
      getDiagnostics: () => diagnostics,
      recordPluginLoads,
      notify,
      openObservability: vi.fn()
    });

    await vi.waitFor(() => expect(recordPluginLoads).toHaveBeenCalledTimes(1));
    expect(notify).not.toHaveBeenCalled();
  });

  it("hands the report to onRecorded before showing it, records once when both the status and a listener carry it", async () => {
    const order: string[] = [];
    const recordPluginLoads = vi.fn(async () => ({ appVersion: "0.25.0", plugins: [{ pluginId: "a", reason: "r" }] }));
    watchPluginUpgrade({
      getStatus: async () => withRuntime,
      // Calls the listener at once, before getStatus resolves
      onStatusChanged: (listener) => {
        listener(withRuntime);
        return () => undefined;
      },
      getDiagnostics: () => diagnostics,
      recordPluginLoads,
      onRecorded: (report) => order.push(`onRecorded ${report?.plugins.length}`),
      notify: () => order.push("notify"),
      openObservability: vi.fn()
    });

    await vi.waitFor(() => expect(order).toEqual(["onRecorded 1", "notify"]));
    expect(recordPluginLoads).toHaveBeenCalledTimes(1);
  });

  it("doesn't notify when recording fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const recordPluginLoads = vi.fn(async () => {
      throw new Error("ipc gone");
    });
    const notify = vi.fn();
    watchPluginUpgrade({
      getStatus: async () => withRuntime,
      onStatusChanged: () => () => undefined,
      getDiagnostics: () => diagnostics,
      recordPluginLoads,
      notify,
      openObservability: vi.fn()
    });

    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(notify).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("createPluginToastGate", () => {
  const toast = (title: string) => ({ title, severity: "warning" as const });

  function gate(hold: boolean) {
    let nextId = 0;
    const shown: string[] = [];
    const dismissed: string[] = [];
    const timers: Array<() => void> = [];
    const result = createPluginToastGate({
      hold,
      notify: (notification) => {
        shown.push(notification.title);
        return { id: `n${nextId++}` };
      },
      dismissToast: (id) => dismissed.push(id),
      setTimer: (callback) => timers.push(callback)
    });
    return { ...result, shown, dismissed, timers };
  }

  it("shows toasts at once on a start that reports nothing", () => {
    const g = gate(false);
    g.notifyAboutPlugin("a", toast("Plugin skipped: a"));
    expect(g.shown).toEqual(["Plugin skipped: a"]);
    expect(g.timers).toHaveLength(0);
  });

  it("holds toasts until the report, and keeps those it lists out of the toasts", () => {
    const g = gate(true);
    g.notifyAboutPlugin("a", toast("Plugin skipped: a"));
    g.notifyAboutPlugin("b", toast("Plugin failed to load: b"));
    expect(g.shown).toEqual([]);

    g.release({ appVersion: "0.25.0", plugins: [{ pluginId: "a", reason: "r" }] });
    // Both reach the notification center; only b's stays a toast
    expect(g.shown).toEqual(["Plugin skipped: a", "Plugin failed to load: b"]);
    expect(g.dismissed).toEqual(["n0"]);

    g.notifyAboutPlugin("c", toast("Plugin skipped: c"));
    g.release(null);
    expect(g.shown).toEqual(["Plugin skipped: a", "Plugin failed to load: b", "Plugin skipped: c"]);
  });

  it("shows held toasts when the report never comes", () => {
    const g = gate(true);
    g.notifyAboutPlugin("a", toast("Plugin skipped: a"));
    g.timers[0]!();
    expect(g.shown).toEqual(["Plugin skipped: a"]);
    expect(g.dismissed).toEqual([]);

    // A report after the timeout doesn't show them again
    g.release({ appVersion: "0.25.0", plugins: [{ pluginId: "a", reason: "r" }] });
    expect(g.shown).toEqual(["Plugin skipped: a"]);
  });
});

describe("watchPluginUpgrade without a report", () => {
  it("calls onRecorded with null when nothing is reported, and when recording fails", async () => {
    const recorded: unknown[] = [];
    const status = { runtimeStatus: { pluginStatuses: [] } } as unknown as BackendGatewayStatus;
    const diagnostics = { discoveredManifestIds: [], activationOrder: [] } as unknown as PluginDiagnostics;
    for (const recordPluginLoads of [vi.fn(async () => null), vi.fn(async () => { throw new Error("ipc gone"); })]) {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      watchPluginUpgrade({
        getStatus: async () => status,
        onStatusChanged: () => () => undefined,
        getDiagnostics: () => diagnostics,
        recordPluginLoads,
        onRecorded: (report) => recorded.push(report),
        notify: vi.fn(),
        openObservability: vi.fn()
      });
      await vi.waitFor(() => expect(recordPluginLoads).toHaveBeenCalled());
      await vi.waitFor(() => expect(recorded.length).toBeGreaterThan(0));
      warn.mockRestore();
      recorded.length = 0;
    }
  });
});
