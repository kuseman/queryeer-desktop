import type { StatThresholds } from "@queryeer/api/plugin/TimeSeries";
import type { ChartSeries } from "./chart-data";
import { formatMetricValue } from "./format";

export type StatLevel = "normal" | "warning" | "critical";

/** Which threshold the value crossed; above for `higherIsWorse` (the default), below otherwise. */
export function statLevel(value: number | undefined, thresholds: StatThresholds | undefined): StatLevel {
  if (value === undefined || !thresholds) {
    return "normal";
  }
  const worse = (limit: number | undefined) =>
    limit !== undefined && (thresholds.higherIsWorse === false ? value <= limit : value >= limit);
  return worse(thresholds.critical) ? "critical" : worse(thresholds.warning) ? "warning" : "normal";
}

/** The points of a sparkline in a `width` × `height` box, gaps splitting it into several lines. */
export function sparklinePaths(times: readonly number[], values: readonly (number | null)[], range: { min: number; max: number }, width: number, height: number): string[] {
  const points = times.map((time, i) => ({ time, value: values[i] })).filter((point) => point.time >= range.min && point.time <= range.max);
  const numbers = points.map((point) => point.value).filter((value): value is number => value !== null);
  if (numbers.length === 0 || range.max <= range.min) {
    return [];
  }
  const low = Math.min(0, ...numbers);
  const high = Math.max(...numbers);
  const span = high - low || 1;
  const paths: string[] = [];
  let current: string[] = [];
  for (const point of points) {
    if (point.value === null) {
      if (current.length > 1) {
        paths.push(current.join(" "));
      }
      current = [];
      continue;
    }
    const x = ((point.time - range.min) / (range.max - range.min)) * width;
    const y = height - ((point.value - low) / span) * height;
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  if (current.length > 1) {
    paths.push(current.join(" "));
  }
  return paths;
}

/** A series' newest value that isn't a gap, or undefined. */
export function latestValue(series: ChartSeries): number | undefined {
  for (let i = series.values.length - 1; i >= 0; i--) {
    const value = series.values[i];
    if (value !== null && value !== undefined) {
      return value;
    }
  }
  return undefined;
}

const SPARK_WIDTH = 160;
const SPARK_HEIGHT = 32;

/** A metric's latest value, large, with a sparkline of the window; coloured by its thresholds. */
export function StatTile({
  title,
  series,
  times,
  range,
  thresholds
}: {
  title: string;
  series: ChartSeries | undefined;
  times: readonly number[];
  range: { min: number; max: number };
  thresholds?: StatThresholds;
}): JSX.Element {
  const latest = series ? latestValue(series) : undefined;
  const level = statLevel(latest, thresholds);
  const paths = series ? sparklinePaths(times, series.values, range, SPARK_WIDTH, SPARK_HEIGHT) : [];
  return (
    <div className={`timeseries-stat timeseries-stat--${level}`}>
      <div className="timeseries-stat__title">{title}</div>
      <div className="timeseries-stat__value">{series ? formatMetricValue(latest, series.metric) : "–"}</div>
      <svg className="timeseries-stat__spark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
        {paths.map((points, i) => (
          <polyline key={i} points={points} fill="none" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
    </div>
  );
}
