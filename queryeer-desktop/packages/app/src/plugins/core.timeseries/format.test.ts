import { describe, expect, it } from "vitest";
import { formatMetricValue, unitLabel } from "./format";

describe("formatMetricValue", () => {
  it("shows a counter as a rate per second", () => {
    expect(formatMetricValue(1234, { kind: "counter", unit: "ops" })).toBe("1.23k ops/s");
    expect(formatMetricValue(3.5 * 1024 * 1024, { kind: "counter", unit: "bytes" })).toBe("3.5 MB/s");
    expect(formatMetricValue(12, { kind: "counter", unit: "count" })).toBe("12/s");
  });

  it("scales gauges and ratios in their own unit", () => {
    expect(formatMetricValue(850, { kind: "ratio", unit: "us" })).toBe("850 µs");
    expect(formatMetricValue(1500, { kind: "ratio", unit: "us" })).toBe("1.5 ms");
    expect(formatMetricValue(2.25, { kind: "gauge", unit: "s" })).toBe("2.25 s");
    expect(formatMetricValue(600, { kind: "gauge", unit: "s" })).toBe("10 min");
    expect(formatMetricValue(42.123, { kind: "gauge", unit: "percent" })).toBe("42.1%");
    expect(formatMetricValue(2_500_000, { kind: "gauge", unit: "count" })).toBe("2.5M");
    expect(formatMetricValue(0, { kind: "gauge", unit: "ms" })).toBe("0 s");
  });

  it("rounds before promoting the unit", () => {
    expect(formatMetricValue(1023.999 * 1024, { kind: "gauge", unit: "bytes" })).toBe("1 MB");
    expect(formatMetricValue(999.999, { kind: "gauge", unit: "count" })).toBe("1k");
  });

  it("shows a dash for no value", () => {
    expect(formatMetricValue(null, { kind: "gauge", unit: "count" })).toBe("–");
    expect(formatMetricValue(Number.NaN, { kind: "gauge", unit: "count" })).toBe("–");
  });
});

describe("unitLabel", () => {
  it("says per second for a counter", () => {
    expect(unitLabel({ kind: "counter", unit: "bytes" })).toBe("bytes/s");
    expect(unitLabel({ kind: "ratio", unit: "us" })).toBe("µs");
    expect(unitLabel({ kind: "gauge", unit: "percent" })).toBe("%");
  });
});
