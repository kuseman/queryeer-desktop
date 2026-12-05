import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimeSeriesChartProps } from "@queryeer/api/plugin/TimeSeries";
import { TimeSeriesChart } from "./TimeSeriesChart";

void React;

type Hook = (u: unknown) => void;
type Recorded = {
  options: { series: { paths?: unknown }[]; bands?: unknown[]; cursor: { drag: { dist?: number } }; hooks: { setCursor: Hook[] } };
  instance: FakePlot;
};

// jsdom has no canvas: a stand-in whose x scale maps 1 px to 1 ms, so a cursor position is a time
const plots = vi.hoisted(() => [] as Recorded[]);
class FakePlot {
  public static paths = { bars: (opts: unknown) => ({ bars: opts }) };
  public scales = { x: { min: 0, max: 0 } };
  public cursor: { idx: number | null; left?: number; top?: number } = { idx: null };
  public over = document.createElement("div");
  public bands: unknown[] = [];
  public constructor(options: Recorded["options"]) {
    this.bands = [...(options.bands ?? [])];
    plots.push({ options, instance: this });
  }
  public posToVal(left: number) {
    return left;
  }
  public setData() {}
  public setScale() {}
  public setSeries() {}
  public setSize() {}
  public addBand(band: unknown) {
    this.bands.push(band);
  }
  public delBand() {
    this.bands = [];
  }
  public batch(run: () => void) {
    run();
  }
  public destroy() {}
}
vi.mock("uplot", () => ({ default: FakePlot }));

const histogram: TimeSeriesChartProps["data"] = {
  times: [0, 1000, 2000],
  series: [
    { key: "error", label: "error", metric: { kind: "gauge", unit: "count" }, values: [1, 2, 3] },
    { key: "info", label: "info", metric: { kind: "gauge", unit: "count" }, values: [10, 20, 30] }
  ]
};

describe("TimeSeriesChart", () => {
  let element: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    plots.length = 0;
    element = document.createElement("div");
    document.body.appendChild(element);
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
  });

  async function render(props: Partial<TimeSeriesChartProps>) {
    await act(async () => {
      root.render(<TimeSeriesChart data={histogram} range={{ min: 0, max: 3000 }} {...props} />);
    });
    // uPlot is imported when the chart first shows
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const plot = plots.at(-1);
    if (!plot) {
      throw new Error("No chart was drawn");
    }
    return plot;
  }

  function pointAt(plot: Recorded, left: number) {
    plot.instance.cursor = { idx: Math.round(left / 1000), left, top: 10 };
  }

  it("draws stacked bars, each series from the one below it", async () => {
    const plot = await render({ style: "bars", stacked: true });

    expect(plot.options.series.slice(1).every((series) => series.paths !== undefined)).toBe(true);
    expect(plot.instance.bands).toEqual([{ series: [2, 1] }]);
  });

  it("picks the bucket clicked, by where the cursor is rather than the nearest start", async () => {
    const onPick = vi.fn();
    const plot = await render({ style: "bars", bucketMs: 1000, onPick });

    // 1.9 s is nearer the bucket starting at 2 s, but inside the one starting at 1 s
    pointAt(plot, 1900);
    plot.instance.over.dispatchEvent(new MouseEvent("mousedown", { clientX: 100 }));
    plot.instance.over.dispatchEvent(new MouseEvent("click", { clientX: 101 }));

    expect(onPick).toHaveBeenCalledWith({ index: 1, time: 1000, range: { min: 1000, max: 2000 } });
  });

  it("starts a drag only beyond the click tolerance, so a press doesn't both pick and zoom", async () => {
    const plot = await render({ style: "bars" });

    expect(plot.options.cursor.drag.dist).toBe(4);
  });

  it("sizes the bars by bucketMs, so a lone bucket isn't as wide as the chart", async () => {
    const plot = await render({ style: "bars", bucketMs: 1000 });

    expect(plot.options.series[1].paths).toMatchObject({ bars: { align: 1, disp: { size: { unit: 1 } } } });
  });

  it("doesn't pick at the end of a drag", async () => {
    const onPick = vi.fn();
    const plot = await render({ style: "bars", onPick });

    pointAt(plot, 1500);
    plot.instance.over.dispatchEvent(new MouseEvent("mousedown", { clientX: 100 }));
    plot.instance.over.dispatchEvent(new MouseEvent("click", { clientX: 160 }));

    expect(onPick).not.toHaveBeenCalled();
  });

  it("shows the bucket's span (with its date: not today) and its values in the tooltip", async () => {
    const plot = await render({ style: "bars", bucketMs: 1000 });

    pointAt(plot, 1500);
    await act(async () => plot.options.hooks.setCursor.forEach((hook) => hook(plot.instance)));

    const tooltip = element.querySelector("[role=tooltip]");
    expect(tooltip?.querySelector(".timeseries-chart__tooltip-time")?.textContent).toBe(
      `${new Date(1000).toLocaleString()} – ${new Date(2000).toLocaleString()}`
    );
    expect([...(tooltip?.querySelectorAll(".timeseries-chart__tooltip-value") ?? [])].map((cell) => cell.textContent)).toEqual(["2", "20"]);
  });

  it("restacks when a series is hidden", async () => {
    const plot = await render({ style: "bars", stacked: true });

    await act(async () => (element.querySelector(".timeseries-chart__legend-item") as HTMLButtonElement).click());

    expect(plot.instance.bands).toEqual([]);
  });
});
