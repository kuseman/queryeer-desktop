import type { MetricDefinition } from "@queryeer/api/plugin/TimeSeries";
import { describe, expect, it } from "vitest";
import { bucketEnd, bucketIndexAt, liveRange, panelData, stackBands, stackValues, toCsv, tooltipTime } from "./chart-data";
import { SeriesStore } from "./series-store";
import { dialArc, dialFraction } from "./DialTile";
import { sparklinePaths, statLevel } from "./StatTile";
import { cellText } from "./TablePanel";

const T0 = Date.UTC(2026, 11, 5, 10, 0, 0);
const query: MetricDefinition = { id: "query", label: "query", kind: "counter", unit: "ops" };
const insert: MetricDefinition = { id: "insert", label: "insert", kind: "counter", unit: "ops" };
const lag: MetricDefinition = { id: "lag", label: "lag", kind: "gauge", unit: "s" };

describe("panelData", () => {
  it("names a series by its metric, adding the label when the panel has several metrics", () => {
    const store = new SeriesStore([query, insert, lag]);
    store.add({ time: T0, values: { query: 1, insert: 1, lag: { "a:1": 0, "b:1": 2 } } }, 1000);

    expect(panelData(store, ["query", "insert"]).series.map((s) => s.label)).toEqual(["query", "insert"]);
    expect(panelData(store, ["lag"]).series.map((s) => s.label)).toEqual(["a:1", "b:1"]);
    expect(panelData(store, ["query", "lag"]).series.map((s) => s.label)).toEqual(["query", "lag a:1", "lag b:1"]);
  });
});

describe("stackValues", () => {
  it("puts each visible series on top of the ones before, a gap counting as 0 below but staying a gap", () => {
    const series = [
      { key: "a", label: "a", metric: query, values: [1, 2, null] },
      { key: "b", label: "b", metric: query, values: [3, null, 4] },
      { key: "c", label: "c", metric: query, values: [10, 10, 10] }
    ];
    expect(stackValues(series, [true, true, true])).toEqual([
      [1, 2, null],
      [4, null, 4],
      [14, 12, 14]
    ]);
    // A hidden series doesn't stack
    expect(stackValues(series, [true, false, true])[2]).toEqual([11, 12, 10]);
  });
});

describe("liveRange", () => {
  it("ends at the newest sample, or now before the first", () => {
    expect(liveRange([T0, T0 + 1000], 60_000, 0)).toEqual({ min: T0 + 1000 - 60_000, max: T0 + 1000 });
    expect(liveRange([], 60_000, T0)).toEqual({ min: T0 - 60_000, max: T0 });
  });
});

describe("toCsv", () => {
  it("lists the rows in the range with the raw values, leaving out gap rows", () => {
    const data = {
      times: [T0, T0 + 1000, T0 + 2000, T0 + 3000],
      series: [
        { key: "a", label: "reads, µs", metric: query, values: [1, null, 3, 4] },
        { key: "b", label: "writes", metric: query, values: [5, null, null, 8] }
      ]
    };
    expect(toCsv(data, { min: T0, max: T0 + 2000 }).split("\n")).toEqual([
      'time,"reads, µs",writes',
      "2026-12-05T10:00:00.000Z,1,5",
      "2026-12-05T10:00:02.000Z,3,"
    ]);
  });
});

describe("StatTile", () => {
  it("is coloured by the thresholds it crosses, above or below", () => {
    expect(statLevel(50, { warning: 80, critical: 95 })).toBe("normal");
    expect(statLevel(80, { warning: 80, critical: 95 })).toBe("warning");
    expect(statLevel(99, { warning: 80, critical: 95 })).toBe("critical");
    expect(statLevel(10, { warning: 20, critical: 5, higherIsWorse: false })).toBe("warning");
    expect(statLevel(3, { warning: 20, critical: 5, higherIsWorse: false })).toBe("critical");
    expect(statLevel(undefined, { warning: 1 })).toBe("normal");
  });

  it("draws a sparkline of the range, split at gaps", () => {
    const paths = sparklinePaths([0, 10, 20, 30, 40], [0, 10, null, 5, 10], { min: 0, max: 40 }, 40, 10);
    expect(paths).toEqual(["0.0,10.0 10.0,0.0", "30.0,5.0 40.0,0.0"]);
    expect(sparklinePaths([0], [null], { min: 0, max: 1 }, 40, 10)).toEqual([]);
  });

  it("shows table cells as text", () => {
    expect(cellText({ a: 1 })).toBe('{"a":1}');
    expect(cellText(null)).toBe("");
    expect(cellText(12)).toBe("12");
  });
});

describe("DialTile", () => {
  it("places a value between min and max, clamped, and nothing without one", () => {
    expect(dialFraction(50, 0, 100)).toBe(0.5);
    expect(dialFraction(150, 0, 100)).toBe(1);
    expect(dialFraction(-5, 0, 100)).toBe(0);
    expect(dialFraction(undefined, 0, 100)).toBeUndefined();
    expect(dialFraction(5, 10, 10)).toBeUndefined();
  });

  it("draws the arc from lower left clockwise, the long way past half of it", () => {
    expect(dialArc(0.5, 0.5)).toBe("");
    // Half of 240° is 120°: the short arc; the whole is 240°: the long one
    expect(dialArc(0, 0.5)).toMatch(/ A 46 46 0 0 1 60\.00 6\.00$/);
    expect(dialArc(0, 1)).toMatch(/^M 20\.16 75\.00 A 46 46 0 1 1 99\.84 75\.00$/);
  });
});

describe("buckets", () => {
  const times = [0, 1000, 2000];

  it("finds the bucket under a time, not the nearest start", () => {
    expect(bucketIndexAt(times, 1900)).toBe(1);
    expect(bucketIndexAt(times, 2000)).toBe(2);
    expect(bucketIndexAt(times, 2999)).toBe(2);
    expect(bucketIndexAt(times, 3000)).toBeNull();
    expect(bucketIndexAt(times, -1)).toBeNull();
    expect(bucketIndexAt(times, 2500, 400)).toBeNull();
    expect(bucketIndexAt([], 5)).toBeNull();
    expect(bucketIndexAt([5], 5)).toBe(0);
  });

  it("ends a bucket after bucketMs, else at the next time, the last as long as the one before", () => {
    expect(bucketEnd(times, 0, 500)).toBe(500);
    expect(bucketEnd(times, 0)).toBe(1000);
    expect(bucketEnd(times, 2)).toBe(3000);
    expect(bucketEnd([5], 0)).toBe(5);
  });

  it("shows a bucket's span, with the date unless all of the range is today", () => {
    const time = new Date(2026, 11, 5, 10, 0, 0).getTime();
    const hour = { min: time, max: time + 3_600_000 };
    expect(tooltipTime(time, hour, 300_000, "en-GB", time)).toBe(`${new Date(time).toLocaleTimeString("en-GB")} – ${new Date(time + 300_000).toLocaleTimeString("en-GB")}`);
    expect(tooltipTime(time, hour, undefined, "en-GB", time)).toBe(new Date(time).toLocaleTimeString("en-GB"));
    // Yesterday's hour, and a range over midnight
    expect(tooltipTime(time, hour, undefined, "en-GB", time + 86_400_000)).toBe(new Date(time).toLocaleString("en-GB"));
    const lateEvening = new Date(2026, 11, 5, 23, 0, 0).getTime();
    expect(tooltipTime(lateEvening, { min: lateEvening, max: lateEvening + 7_200_000 }, undefined, "en-GB", lateEvening)).toBe(new Date(lateEvening).toLocaleString("en-GB"));
  });

  it("fills each visible stacked series down to the visible one below it", () => {
    expect(stackBands([true, true, true])).toEqual([{ series: [2, 1] }, { series: [3, 2] }]);
    expect(stackBands([true, false, true])).toEqual([{ series: [3, 1] }]);
    expect(stackBands([false, true])).toEqual([]);
  });
});

describe("stackValues for bars", () => {
  it("gives a missing value no height, so the bars above stand on the ones below", () => {
    const counts = (key: string, values: (number | null)[]) => ({ key, label: key, metric: { kind: "gauge" as const, unit: "count" as const }, values });
    const series = [counts("a", [5]), counts("b", [null]), counts("c", [3])];

    expect(stackValues(series, [true, true, true], true)).toEqual([[5], [5], [8]]);
    expect(stackValues(series, [true, true, true])).toEqual([[5], [null], [8]]);
  });
});
