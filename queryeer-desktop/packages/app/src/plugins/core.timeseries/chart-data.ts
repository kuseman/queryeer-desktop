import type { TimeSeriesChartProps, TimeSeriesChartSeries } from "@queryeer/api/plugin/TimeSeries";
import { formatMetricValue } from "./format";
import type { SeriesStore } from "./series-store";

/** One drawn series of a chart. */
export type ChartSeries = TimeSeriesChartSeries;

/** A chart's times (epoch ms) and its series aligned with them. */
export type ChartData = TimeSeriesChartProps["data"];

/**
 * A panel's series from the store: each metric's labels in the order they appeared. A series is named by its metric's
 * label, plus its own label when it has one; by its own label alone when the panel shows a single metric.
 */
export function panelData(store: SeriesStore, metricIds: readonly string[]): ChartData {
  const single = metricIds.length === 1;
  const series = store.series(metricIds).map((info) => ({
    key: info.key,
    label: info.label === undefined ? info.metric.label : single ? info.label : `${info.metric.label} ${info.label}`,
    metric: info.metric,
    values: store.values(info.key)
  }));
  return { times: store.times, series };
}

/**
 * Stacked values: each series on top of the ones before it, counting a gap as 0 under the others but keeping it a gap
 * in its own series. Only the visible series stack.
 */
export function stackValues(series: readonly ChartSeries[], visible: readonly boolean[], gapsAsZero = false): (number | null)[][] {
  const length = series[0]?.values.length ?? 0;
  const sums = new Array<number>(length).fill(0);
  return series.map((entry, index) => {
    if (visible[index] === false) {
      return [...entry.values];
    }
    return entry.values.map((value, i) => {
      if (value === null) {
        // With gapsAsZero (bars): no height, so the bars above still stand on the ones below
        return gapsAsZero ? sums[i] : null;
      }
      sums[i] += value;
      return sums[i];
    });
  });
}

/** The x range to show: the window up to the newest sample (or `now` before the first). */
export function liveRange(times: readonly number[], windowMs: number, now: number): { min: number; max: number } {
  const max = times.length > 0 ? times[times.length - 1] : now;
  return { min: max - windowMs, max };
}

/** The rows of `data` within `[min, max]` as CSV: an ISO time, then each series' raw value. */
export function toCsv(data: ChartData, range: { min: number; max: number }): string {
  const header = ["time", ...data.series.map((series) => series.label)];
  const lines = [header.map(csvCell).join(",")];
  data.times.forEach((time, i) => {
    if (time < range.min || time > range.max) {
      return;
    }
    const values = data.series.map((series) => series.values[i]);
    if (values.every((value) => value === null)) {
      // A gap row, not a sample
      return;
    }
    lines.push([new Date(time).toISOString(), ...values.map((value) => (value === null ? "" : String(value)))].map(csvCell).join(","));
  });
  return lines.join("\n");
}

/** The values at row `index`, formatted, for a tooltip. */
export function tooltipRows(data: ChartData, index: number): { label: string; value: string; key: string }[] {
  return data.series.map((series) => ({ key: series.key, label: series.label, value: formatMetricValue(series.values[index], series.metric) }));
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * The bucket under `x`: the last time at or before it, when `x` is within the bucket (`bucketMs`, or up to the next
 * time). Null before the first bucket and after the last one ends.
 */
export function bucketIndexAt(times: readonly number[], x: number, bucketMs?: number): number | null {
  let low = 0;
  let high = times.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (times[middle] <= x) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (found < 0) {
    return null;
  }
  const end = bucketEnd(times, found, bucketMs);
  return x < end || x === times[found] ? found : null;
}

/** Where the bucket at `index` ends: `bucketMs` after it, else at the next time (the last one: as long as the one before). */
export function bucketEnd(times: readonly number[], index: number, bucketMs?: number): number {
  if (bucketMs !== undefined && bucketMs > 0) {
    return times[index] + bucketMs;
  }
  const next = times[index + 1];
  if (next !== undefined) {
    return next;
  }
  const previous = times[index - 1];
  return previous !== undefined ? times[index] + (times[index] - previous) : times[index];
}

/**
 * The tooltip's time: the bucket's span when the chart has buckets, with the date unless all of the range shown is
 * today.
 */
export function tooltipTime(time: number, range: { min: number; max: number }, bucketMs?: number, locale?: string, now: number = Date.now()): string {
  const day = (value: number) => new Date(value).toDateString();
  const today = day(now);
  // Ends are exclusive: a range or bucket ending at midnight tonight is still today
  const withDate = day(range.min) !== today || day(range.max - 1) !== today || (bucketMs !== undefined && day(time + bucketMs - 1) !== today);
  const format = (value: number) => (withDate ? new Date(value).toLocaleString(locale) : new Date(value).toLocaleTimeString(locale));
  return bucketMs !== undefined && bucketMs > 0 ? `${format(time)} – ${format(time + bucketMs)}` : format(time);
}

/**
 * uPlot bands that fill each visible stacked series down to the visible one below it (1-based series indices), so a
 * series' fill or bars don't cover the ones under it.
 */
export function stackBands(visible: readonly boolean[]): { series: [number, number] }[] {
  const bands: { series: [number, number] }[] = [];
  let below = -1;
  visible.forEach((show, i) => {
    if (!show) {
      return;
    }
    if (below >= 0) {
      bands.push({ series: [i + 1, below + 1] });
    }
    below = i;
  });
  return bands;
}
