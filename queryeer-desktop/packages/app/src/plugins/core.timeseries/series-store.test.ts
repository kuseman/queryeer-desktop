import type { MetricDefinition } from "@queryeer/api/plugin/TimeSeries";
import { describe, expect, it } from "vitest";
import { SeriesStore, seriesKey } from "./series-store";

const gauge: MetricDefinition = { id: "connections", label: "current", kind: "gauge", unit: "count" };
const counter: MetricDefinition = { id: "ops", label: "query", kind: "counter", unit: "ops" };
const ratio: MetricDefinition = { id: "latency", label: "reads", kind: "ratio", unit: "us" };

const T0 = 1_700_000_000_000;

describe("SeriesStore", () => {
  it("draws a gauge as it is", () => {
    const store = new SeriesStore([gauge]);
    store.add({ time: T0, values: { connections: 5 } }, 1000);
    store.add({ time: T0 + 1000, values: { connections: 7 } }, 1000);

    expect(store.times).toEqual([T0, T0 + 1000]);
    expect(store.values("connections")).toEqual([5, 7]);
    expect(store.latest("connections")).toEqual({ time: T0 + 1000, value: 7 });
  });

  it("turns a counter into a rate per second from the samples' own times, with no point for the first", () => {
    const store = new SeriesStore([counter]);
    store.add({ time: T0, values: { ops: 100 } }, 1000);
    // Late by a second: the rate is over the 2 s that passed, not the interval
    store.add({ time: T0 + 2000, values: { ops: 300 } }, 1000);
    store.add({ time: T0 + 3000, values: { ops: 350 } }, 1000);

    expect(store.values("ops")).toEqual([null, 100, 50]);
  });

  it("leaves a gap where a counter goes down, and starts again from the new value", () => {
    const store = new SeriesStore([counter]);
    store.add({ time: T0, values: { ops: 500 } }, 1000);
    store.add({ time: T0 + 1000, values: { ops: 10 } }, 1000);
    store.add({ time: T0 + 2000, values: { ops: 30 } }, 1000);

    expect(store.values("ops")).toEqual([null, null, 20]);
  });

  it("divides a ratio's deltas, with no point when the denominator didn't move", () => {
    const store = new SeriesStore([ratio]);
    store.add({ time: T0, values: { latency: { numerator: 1000, denominator: 10 } } }, 1000);
    store.add({ time: T0 + 1000, values: { latency: { numerator: 1600, denominator: 13 } } }, 1000);
    store.add({ time: T0 + 2000, values: { latency: { numerator: 1600, denominator: 13 } } }, 1000);
    store.add({ time: T0 + 3000, values: { latency: { numerator: 1700, denominator: 14 } } }, 1000);

    expect(store.values("latency")).toEqual([null, 200, null, 100]);
  });

  it("makes a series per label, backfilled where it didn't exist yet", () => {
    const lag: MetricDefinition = { id: "lag", label: "lag", kind: "gauge", unit: "s" };
    const store = new SeriesStore([lag]);
    store.add({ time: T0, values: { lag: { "a:27017": 0 } } }, 1000);
    store.add({ time: T0 + 1000, values: { lag: { "a:27017": 1, "b:27017": 3 } } }, 1000);

    expect(store.series().map((series) => series.label)).toEqual(["a:27017", "b:27017"]);
    expect(store.values(seriesKey("lag", "b:27017"))).toEqual([null, 3]);
  });

  it("has no point for a value that isn't available, and a counter starts afresh after it", () => {
    const store = new SeriesStore([counter, gauge]);
    store.add({ time: T0, values: { ops: 100, connections: 1 } }, 1000);
    store.add({ time: T0 + 1000, values: { ops: null } }, 1000);
    store.add({ time: T0 + 2000, values: { ops: 300, connections: 2 } }, 1000);
    store.add({ time: T0 + 3000, values: { ops: 400, connections: 2 } }, 1000);

    expect(store.values("ops")).toEqual([null, null, null, 100]);
    expect(store.values("connections")).toEqual([1, null, 2, 2]);
  });

  it("draws a gap when no sample came for 2.5 intervals", () => {
    const store = new SeriesStore([gauge]);
    store.add({ time: T0, values: { connections: 1 } }, 1000);
    store.add({ time: T0 + 2000, values: { connections: 2 } }, 1000);
    store.add({ time: T0 + 6000, values: { connections: 3 } }, 1000);

    expect(store.times).toEqual([T0, T0 + 2000, T0 + 3000, T0 + 6000]);
    expect(store.values("connections")).toEqual([1, 2, null, 3]);
  });

  it("ignores a sample that isn't newer than the last", () => {
    const store = new SeriesStore([gauge]);
    store.add({ time: T0, values: { connections: 1 } }, 1000);

    expect(store.add({ time: T0, values: { connections: 2 } }, 1000)).toBe(false);
    expect(store.add({ time: T0 - 1, values: { connections: 2 } }, 1000)).toBe(false);
    expect(store.values("connections")).toEqual([1]);
  });

  it("keeps the history of the longest window only", () => {
    const store = new SeriesStore([gauge], 10_000);
    for (let i = 0; i <= 15; i++) {
      store.add({ time: T0 + i * 1000, values: { connections: i } }, 1000);
    }

    expect(store.times[0]).toBe(T0 + 5000);
    expect(store.values("connections")[0]).toBe(5);
    expect(store.times).toHaveLength(11);
  });

  it("keeps the latest tables, and clear drops everything but the known series", () => {
    const store = new SeriesStore([counter]);
    store.add({ time: T0, values: { ops: 1 }, tables: { slow: { columns: ["op"], rows: [["find"]] } } }, 1000);
    store.add({ time: T0 + 1000, values: { ops: 2 } }, 1000);
    expect(store.table("slow")?.rows).toEqual([["find"]]);

    const revision = store.revision;
    store.clear();
    expect(store.revision).toBeGreaterThan(revision);
    expect(store.times).toEqual([]);
    expect(store.table("slow")).toBeUndefined();
    expect(store.series().map((series) => series.key)).toEqual(["ops"]);
    // The first sample after a clear has no rate
    store.add({ time: T0 + 2000, values: { ops: 5 } }, 1000);
    expect(store.values("ops")).toEqual([null]);
  });

  it("judges a gap by the longer interval when the user lowers it", () => {
    const store = new SeriesStore([gauge]);
    store.add({ time: T0, values: { connections: 1 } }, 15_000);
    // Lowered to 1 s; the next sample is 11 s later: not a gap
    store.add({ time: T0 + 11_000, values: { connections: 2 } }, 1000);
    store.add({ time: T0 + 12_000, values: { connections: 3 } }, 1000);

    expect(store.values("connections")).toEqual([1, 2, 3]);
  });

  it("forgets a label that stopped reporting once it has no point left", () => {
    const lag: MetricDefinition = { id: "lag", label: "lag", kind: "gauge", unit: "s" };
    const store = new SeriesStore([lag], 2000);
    store.add({ time: T0, values: { lag: { a: 1, b: 2 } } }, 1000);
    store.add({ time: T0 + 1000, values: { lag: { a: 1 } } }, 1000);
    expect(store.series().map((series) => series.label)).toEqual(["a", "b"]);

    store.add({ time: T0 + 2000, values: { lag: { a: 1 } } }, 1000);
    store.add({ time: T0 + 3000, values: { lag: { a: 1 } } }, 1000);
    expect(store.series().map((series) => series.label)).toEqual(["a"]);
    expect(store.values(seriesKey("lag", "b"))).toEqual([]);
  });
});
