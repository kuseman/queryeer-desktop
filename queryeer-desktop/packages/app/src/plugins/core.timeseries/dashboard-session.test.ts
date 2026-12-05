import type { DashboardDefinition } from "@queryeer/api/plugin/TimeSeries";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTimeSeriesRegistry, dashboardUri, getDashboardFactory, resetDashboardRegistry, setDashboardOpener } from "./dashboard-registry";
import { DashboardSession, disposeAllSessions, disposeSessionsExcept, existingSession, sessionFor } from "./dashboard-session";

function definition(overrides: Partial<DashboardDefinition> = {}): DashboardDefinition {
  let ops = 0;
  return {
    title: "shop-prod (Overview)",
    intervalMs: 1000,
    metrics: [{ id: "ops", label: "ops", kind: "counter", unit: "ops" }],
    panels: [{ kind: "line", title: "Operations", metrics: ["ops"] }],
    sample: async () => ({ time: Date.now(), values: { ops: (ops += 10) } }),
    ...overrides
  };
}

describe("dashboard registry", () => {
  afterEach(() => resetDashboardRegistry());

  it("makes one URI per plugin, kind and params, whatever the params' order", () => {
    const a = dashboardUri({ pluginId: "com.example.mongodb", kind: "overview", params: { connectionId: "c 1", database: "shop" } });
    const b = dashboardUri({ pluginId: "com.example.mongodb", kind: "overview", params: { database: "shop", connectionId: "c 1" } });
    expect(a).toBe(b);
    expect(a.startsWith("timeseries://dashboard/com.example.mongodb/overview?")).toBe(true);
    expect(dashboardUri({ pluginId: "p", kind: "k", params: {} })).toBe("timeseries://dashboard/p/k");
  });

  it("keeps each plugin's kinds its own, and opens only registered ones", async () => {
    const opener = vi.fn(async () => undefined);
    const mongo = createTimeSeriesRegistry("com.example.mongodb");
    const elastic = createTimeSeriesRegistry("com.example.elastic");
    const factory = () => definition();
    const registration = mongo.registerDashboard("overview", factory);

    await expect(mongo.openDashboard("overview", { connectionId: "c1" })).rejects.toThrow("core.timeseries isn't active");
    setDashboardOpener(opener);
    await mongo.openDashboard("overview", { connectionId: "c1" });
    expect(opener).toHaveBeenCalledWith({ pluginId: "com.example.mongodb", kind: "overview", params: { connectionId: "c1" } });
    await expect(elastic.openDashboard("overview")).rejects.toThrow("No dashboard 'overview' is registered by com.example.elastic");

    registration.dispose();
    expect(getDashboardFactory("com.example.mongodb", "overview")).toBeUndefined();
  });
});

describe("DashboardSession", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });

  afterEach(() => {
    disposeAllSessions();
    resetDashboardRegistry();
    vi.useRealTimers();
  });

  it("asks the plugin's factory for the definition on start, then polls into its history", async () => {
    const factory = vi.fn((params: Record<string, unknown>) => definition({ title: `${String(params.connectionId)} (Overview)` }));
    createTimeSeriesRegistry("mongo").registerDashboard("overview", factory);
    const onDefinition = vi.fn();
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: { connectionId: "c1" } }, onDefinition);

    expect(session.phase).toBe("idle");
    await session.start();
    expect(factory).toHaveBeenCalledWith({ connectionId: "c1" });
    expect(onDefinition).toHaveBeenCalledWith(expect.objectContaining({ title: "c1 (Overview)" }));
    expect(session.phase).toBe("live");
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.store?.values("ops")).toEqual([null, 10, 10]);
    expect(session.running).toBe(true);
    expect(session.lastSuccessAt).toBeDefined();

    session.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(session.store?.times).toHaveLength(3);
    expect(session.running).toBe(false);

    // Resumed: keeps the history and the definition; the pause shows as a gap
    await session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.store?.values("ops")).toEqual([null, 10, 10, null, 2]);
    expect(factory).toHaveBeenCalledTimes(1);

    session.clear();
    expect(session.store?.times).toHaveLength(0);
    session.dispose();
  });

  it("fails with why when the plugin's factory isn't there, and starts once it is", async () => {
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });

    await session.start();
    expect(session.phase).toBe("failed");
    expect(session.failure).toContain("No dashboard 'overview' is registered by mongo");

    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition());
    await session.start();
    expect(session.phase).toBe("live");
    session.dispose();
  });

  it("refuses a definition whose panels name metrics it doesn't define", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition({ panels: [{ kind: "stat", title: "Lag", metric: "lag" }] }));
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });

    await session.start();
    expect(session.failure).toBe('Panel "Lag" names metrics the dashboard doesn\'t define: lag');
  });

  it("refuses a dial without a finite min and a max above it", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () =>
      definition({ panels: [{ kind: "dial", title: "CPU", metric: "ops", min: 10, max: 10 }] })
    );
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });

    await session.start();
    expect(session.failure).toBe('Dial "CPU" needs a finite min and a max above it');
  });

  it("shows a failed sample until one succeeds, and keeps polling", async () => {
    let fail = true;
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () =>
      definition({
        sample: async () => {
          if (fail) {
            throw new Error("not authorized on admin to execute command { serverStatus: 1 }");
          }
          return { time: Date.now(), values: { ops: 1 } };
        }
      })
    );
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });
    await session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.error?.message).toContain("not authorized");

    fail = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(session.error).toBeUndefined();
    session.dispose();
  });

  it("notifies its subscribers on every change", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition());
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });
    const listener = vi.fn();
    session.subscribe(listener);
    const before = session.snapshot;

    await session.start();
    expect(listener).toHaveBeenCalled();
    expect(session.snapshot).toBeGreaterThan(before);
    session.setWindow(60 * 60_000);
    expect(session.windowMs).toBe(60 * 60_000);
    session.dispose();
  });

  it("keeps a session per tab, and disposes those of closed tabs", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition());
    const descriptor = { pluginId: "mongo", kind: "overview", params: {} };
    const first = sessionFor("file-1", descriptor);
    expect(sessionFor("file-1", descriptor)).toBe(first);
    await first.start();

    disposeSessionsExcept(new Set(["file-2"]));
    expect(existingSession("file-1")).toBeUndefined();
    // Disposed: stopped polling
    const times = first.store?.times.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(first.store?.times.length).toBe(times);
  });

  it("stops when its plugin's factory goes, and says so", async () => {
    const registration = createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition());
    const session = sessionFor("file-1", { pluginId: "mongo", kind: "overview", params: {} });
    await session.start();
    expect(session.running).toBe(true);

    registration.dispose();
    expect(session.phase).toBe("failed");
    expect(session.failure).toContain("no longer active");
    expect(session.running).toBe(false);
  });

  it("offers the dashboard's own window, kept within the history", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition({ windowMs: 3 * 60 * 60_000 }));
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });
    await session.start();
    expect(session.windowMs).toBe(60 * 60_000);
    session.dispose();
  });
});
