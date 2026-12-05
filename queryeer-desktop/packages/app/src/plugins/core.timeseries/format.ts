import type { MetricDefinition, MetricUnit } from "@queryeer/api/plugin/TimeSeries";

/**
 * A value as shown, scaled to its unit: 1.2k ops/s, 3.4 MB/s, 850 µs, 42%. A counter is a rate, so its unit is per
 * second; a gauge and a ratio are in the metric's own unit.
 */
export function formatMetricValue(value: number | null | undefined, metric: Pick<MetricDefinition, "kind" | "unit">): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "–";
  }
  const perSecond = metric.kind === "counter";
  return formatUnit(value, metric.unit, perSecond);
}

export function formatUnit(value: number, unit: MetricUnit, perSecond = false): string {
  const rate = perSecond ? "/s" : "";
  switch (unit) {
    case "bytes":
      return `${scaled(value, 1024, ["B", "KB", "MB", "GB", "TB", "PB"])}${rate}`;
    case "us":
      return `${duration(value / 1_000_000)}${rate}`;
    case "ms":
      return `${duration(value / 1000)}${rate}`;
    case "s":
      return `${duration(value)}${rate}`;
    case "percent":
      return `${round(value)}%${rate}`;
    case "ops":
      return `${scaled(value, 1000, ["", "k", "M", "G", "T"], "")} ops${rate}`;
    case "count":
      return `${scaled(value, 1000, ["", "k", "M", "G", "T"], "")}${rate}`;
  }
}

/** The unit as an axis says it: "ops/s", "bytes/s", "µs". */
export function unitLabel(metric: Pick<MetricDefinition, "kind" | "unit">): string {
  const base = metric.unit === "us" ? "µs" : metric.unit === "percent" ? "%" : metric.unit;
  return metric.kind === "counter" ? `${base}/s` : base;
}

function scaled(value: number, base: number, units: string[], separator = " "): string {
  let index = 0;
  let scaledValue = value;
  // Rounded before promoting, so 1023.96 KB shows as 1 MB, not 1024 KB
  while (Math.abs(Number(round(scaledValue))) >= base && index < units.length - 1) {
    scaledValue /= base;
    index++;
  }
  return `${round(scaledValue)}${units[index] === "" ? "" : separator}${units[index]}`;
}

/** Seconds as µs, ms, s or min, whichever reads best. */
function duration(seconds: number): string {
  const magnitude = Math.abs(seconds);
  if (magnitude === 0) {
    return "0 s";
  }
  if (magnitude < 0.001) {
    return `${round(seconds * 1_000_000)} µs`;
  }
  if (magnitude < 1) {
    return `${round(seconds * 1000)} ms`;
  }
  if (magnitude < 120) {
    return `${round(seconds)} s`;
  }
  return `${round(seconds / 60)} min`;
}

/** Three significant digits at most, no trailing zeros: 1.23, 12.3, 123, 1234. */
function round(value: number): string {
  const magnitude = Math.abs(value);
  const decimals = magnitude >= 100 ? 0 : magnitude >= 10 ? 1 : 2;
  return String(Number(value.toFixed(decimals)));
}
