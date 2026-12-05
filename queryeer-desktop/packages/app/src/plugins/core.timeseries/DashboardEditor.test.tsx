import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardDefinition } from "@queryeer/api/plugin/TimeSeries";
import { DashboardEditor } from "./DashboardEditor";
import { createTimeSeriesRegistry, resetDashboardRegistry } from "./dashboard-registry";
import { DashboardSession } from "./dashboard-session";

void React;

// jsdom has no canvas: a stand-in that records what it was asked to draw
const plots = vi.hoisted(() => [] as { series: { label?: string }[]; data: unknown[]; destroyed: boolean }[]);
vi.mock("uplot", () => ({
  default: class {
    public scales = { x: { min: 0, max: 0 } };
    public cursor = { idx: null };
    public over = document.createElement("div");
    private readonly record: { series: { label?: string }[]; data: unknown[]; destroyed: boolean };
    public constructor(options: { series: { label?: string }[] }, data: unknown[]) {
      this.record = { series: options.series, data, destroyed: false };
      plots.push(this.record);
    }
    public setData(data: unknown[]) {
      this.record.data = data;
    }
    public setScale() {}
    public setSeries() {}
    public setSize() {}
    public batch(run: () => void) {
      run();
    }
    public destroy() {
      this.record.destroyed = true;
    }
  }
}));

function definition(): DashboardDefinition {
  let ops = 0;
  return {
    title: "shop-prod (Overview)",
    intervalMs: 1000,
    metrics: [
      { id: "ops", label: "query", kind: "counter", unit: "ops" },
      { id: "connections", label: "connections", kind: "gauge", unit: "count" }
    ],
    panels: [
      { kind: "stat", title: "Connections", metric: "connections", thresholds: { warning: 100 } },
      { kind: "dial", title: "Connections used", metric: "connections", max: 200, thresholds: { critical: 150 } },
      { kind: "line", title: "Operations/s", metrics: ["ops"] },
      { kind: "table", title: "Slowest operations", table: "slow" }
    ],
    sample: async () => ({
      time: Date.now(),
      values: { ops: (ops += 50), connections: 120 },
      tables: { slow: { columns: ["op", "ns", "seconds"], rows: [["find", "shop.orders", 12]] } }
    })
  };
}

describe("DashboardEditor", () => {
  let element: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    plots.length = 0;
    element = document.createElement("div");
    document.body.appendChild(element);
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
    resetDashboardRegistry();
    vi.useRealTimers();
  });

  const button = (text: string) => [...element.querySelectorAll("button")].find((b) => b.textContent === text);

  it("waits for Start when restored, then shows the panels as samples come in", async () => {
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => definition());
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {}, title: "shop-prod (Overview)" });
    const copyText = vi.fn(async () => undefined);

    await act(async () => root.render(<DashboardEditor session={session} copyText={copyText} />));
    expect(element.textContent).toContain("shop-prod (Overview)");
    expect(element.textContent).toContain("Its history is kept in memory only");

    await act(async () => {
      button("Start")?.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(element.querySelector(".timeseries-stat__value")?.textContent).toBe("120");
    expect(element.querySelector(".timeseries-stat--warning")).not.toBeNull();
    const dial = element.querySelector(".timeseries-dial");
    expect(dial?.querySelector(".timeseries-dial__text")?.textContent).toBe("120");
    expect(dial?.querySelector(".timeseries-dial__value")).not.toBeNull();
    expect(dial?.querySelectorAll(".timeseries-dial__tick")).toHaveLength(1);
    expect(dial?.classList.contains("timeseries-stat--normal")).toBe(true);
    expect(element.querySelector(".timeseries-table td")?.textContent).toBe("find");
    expect(plots.at(-1)?.series.map((s) => s.label)).toEqual([undefined, "query"]);
    expect(plots.at(-1)?.data).toEqual([[1_700_000_000_000, 1_700_000_001_000], [null, 50]]);
    expect(element.querySelector(".timeseries-chart__legend")?.textContent).toBe("query");

    await act(async () => button("Copy CSV")?.click());
    expect(copyText).toHaveBeenCalledWith(expect.stringContaining("time,query\n"));

    await act(async () => button("Pause")?.click());
    expect(session.running).toBe(false);
    expect(element.textContent).toContain("Paused");
    expect(button("Resume")).toBeDefined();
    session.dispose();
  });

  it("says why a dashboard can't start, with a way to try again", async () => {
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });

    await act(async () => root.render(<DashboardEditor session={session} copyText={async () => undefined} />));
    await act(async () => {
      button("Start")?.click();
    });
    expect(element.querySelector("[role=alert]")?.textContent).toContain("No dashboard 'overview' is registered by mongo");
    expect(button("Try again")).toBeDefined();
  });

  it("shows a failed sample in a strip, with when the last one succeeded", async () => {
    let fail = false;
    createTimeSeriesRegistry("mongo").registerDashboard("overview", () => ({
      ...definition(),
      sample: async () => {
        if (fail) {
          throw new Error("connection refused");
        }
        return { time: Date.now(), values: { ops: 1, connections: 1 } };
      }
    }));
    const session = new DashboardSession({ pluginId: "mongo", kind: "overview", params: {} });
    await act(async () => root.render(<DashboardEditor session={session} copyText={async () => undefined} />));
    await act(async () => {
      button("Start")?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    fail = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const strip = element.querySelector(".timeseries-dashboard__error");
    expect(strip?.textContent).toContain("connection refused");
    expect(strip?.textContent).toContain("last sample");
    session.dispose();
  });
});
