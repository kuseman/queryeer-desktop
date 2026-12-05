import type { StatThresholds } from "@queryeer/api/plugin/TimeSeries";
import type { ChartSeries } from "./chart-data";
import { formatMetricValue } from "./format";
import { latestValue, statLevel } from "./StatTile";

/** The arc runs 240° clockwise, from lower left (-120°, 0° being 12 o'clock) to lower right (+120°). */
const SWEEP = 240;
const START = -SWEEP / 2;
const CX = 60;
// Room below the arc's ends for the min and max labels
const CY = 52;
const R = 46;

/** Where `value` sits on the arc between `min` and `max`, from 0 to 1 (clamped); undefined without a value. */
export function dialFraction(value: number | undefined, min: number, max: number): number | undefined {
  if (value === undefined || !(max > min)) {
    return undefined;
  }
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

function point(fraction: number, radius: number = R): { x: number; y: number } {
  const angle = ((START + fraction * SWEEP) * Math.PI) / 180;
  return { x: CX + radius * Math.sin(angle), y: CY - radius * Math.cos(angle) };
}

/** An SVG path along the arc from fraction `from` to `to`; empty when there is nothing to draw. */
export function dialArc(from: number, to: number): string {
  if (!(to > from)) {
    return "";
  }
  const start = point(from);
  const end = point(to);
  const largeArc = (to - from) * SWEEP > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${R} ${R} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/** A metric's latest value on an arc between `min` and `max`, coloured by its thresholds, which are marked on the arc. */
export function DialTile({
  title,
  series,
  min,
  max,
  thresholds
}: {
  title: string;
  series: ChartSeries | undefined;
  min: number;
  max: number;
  thresholds?: StatThresholds;
}): JSX.Element {
  const latest = series ? latestValue(series) : undefined;
  const level = statLevel(latest, thresholds);
  const fraction = dialFraction(latest, min, max);
  const ticks = [thresholds?.warning, thresholds?.critical]
    .map((limit) => dialFraction(limit, min, max))
    .filter((tick): tick is number => tick !== undefined && tick > 0 && tick < 1);
  const text = series ? formatMetricValue(latest, series.metric) : "–";
  const label = (value: number) => (series ? formatMetricValue(value, series.metric) : String(value));
  return (
    <div className={`timeseries-stat timeseries-dial timeseries-stat--${level}`}>
      <div className="timeseries-stat__title">{title}</div>
      <svg className="timeseries-dial__arc" viewBox="0 0 120 92" role="img" aria-label={`${title}: ${series ? text : "no value"}`}>
        <path className="timeseries-dial__track" d={dialArc(0, 1)} />
        {fraction !== undefined && fraction > 0 ? <path className="timeseries-dial__value" d={dialArc(0, fraction)} /> : null}
        {ticks.map((tick, i) => {
          const inner = point(tick, R - 7);
          const outer = point(tick, R + 7);
          return <line key={i} className="timeseries-dial__tick" x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} />;
        })}
        {/* A long value (e.g. "1,234.5 ops/s") in smaller type, so it stays inside the arc */}
        <text className={`timeseries-dial__text${text.length > 7 ? " timeseries-dial__text--long" : ""}`} x={CX} y={CY + 6} textAnchor="middle">
          {text}
        </text>
        <text className="timeseries-dial__limit" x={point(0).x} y={88} textAnchor="middle">
          {label(min)}
        </text>
        <text className="timeseries-dial__limit" x={point(1).x} y={88} textAnchor="middle">
          {label(max)}
        </text>
      </svg>
    </div>
  );
}
