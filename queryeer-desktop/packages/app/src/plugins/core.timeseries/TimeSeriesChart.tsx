import type { TimeSeriesChartProps } from "@queryeer/api/plugin/TimeSeries";
import { useEffect, useMemo, useRef, useState } from "react";
import type uPlot from "uplot";
import { getThemeService } from "../core.themes/runtime";
import { bucketEnd, bucketIndexAt, stackBands, stackValues, tooltipRows, tooltipTime } from "./chart-data";
import { readChartTheme, seriesColor, withAlpha, type ChartTheme } from "./chart-theme";
import { formatMetricValue } from "./format";

const DEFAULT_HEIGHT = 180;

/** Moved less than this between press and release, a click picks rather than drags. */
const PICK_TOLERANCE_PX = 3;

/**
 * Bars from each time to the right: `bucketMs` wide (less a little air) when the chart has buckets, so a lone bucket
 * or buckets with empty ones left out keep their width; else as wide as the smallest gap between two times.
 */
function barPaths(UPlot: typeof uPlot, bucketMs: number | undefined): uPlot.Series.PathBuilder | undefined {
  if (bucketMs === undefined || !(bucketMs > 0)) {
    return UPlot.paths.bars?.({ size: [0.9, Infinity], align: 1 });
  }
  return UPlot.paths.bars?.({
    align: 1,
    disp: {
      // Scale values (1): the bars start at the times, and their width is in time
      x0: { unit: 1, values: (u) => u.data[0] as number[] },
      size: { unit: 1, values: () => [bucketMs * 0.9] }
    }
  });
}

/**
 * A chart of time series, lines or bars, drawn on canvas by uPlot: a legend that hides a series on click and shows
 * only it on double-click, one tooltip for the time (or bucket) under the cursor, drag to zoom, click to pick, and the
 * theme's colours (redrawn when the theme changes). It draws what it is given and doesn't poll.
 */
export function TimeSeriesChart({
  data,
  range,
  style = "line",
  bucketMs,
  stacked = false,
  min,
  max,
  height = DEFAULT_HEIGHT,
  onZoom,
  onPick
}: TimeSeriesChartProps): JSX.Element {
  const bars = style === "bars";
  const container = useRef<HTMLDivElement | null>(null);
  // Loaded when the first chart shows: uPlot reads the window (matchMedia) as soon as it is imported
  const [UPlot, setUPlot] = useState<typeof uPlot | null>(null);
  const plot = useRef<uPlot | null>(null);
  // Set by a drag-select: only then is a change of the x scale the user's zoom. uPlot also sets the scale itself, e.g.
  // in its first commit after a rebuild, which must not stop the dashboard following the newest samples
  const userSelected = useRef(false);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const [theme, setTheme] = useState<ChartTheme>(() => readChartTheme());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [tooltip, setTooltip] = useState<{ index: number; left: number; top: number } | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  // Every settings change notifies; a new theme object only when a colour changed, since it rebuilds the chart
  useEffect(
    () =>
      getThemeService()?.subscribe(() => {
        const next = readChartTheme();
        setTheme((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      }) ?? undefined,
    []
  );

  useEffect(() => {
    let cancelled = false;
    void import("uplot").then((module) => {
      if (!cancelled) {
        setUPlot(() => module.default);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The series' identity: a new series (a label that appeared) rebuilds the chart
  const seriesKeys = data.series.map((series) => series.key).join("\u0000");
  const visible = useMemo(() => data.series.map((series) => !hidden.has(series.key)), [data.series, hidden]);
  const visibleRef = useRef(visible);
  // The visibility the chart has: built with the current one; later changes are applied together with the data
  const appliedVisibility = useRef<string | null>(null);
  visibleRef.current = visible;
  // Only a change of what is hidden is applied to the chart, not every new sample
  const visibilityKey = visible.map((show) => (show ? "1" : "0")).join("");

  // Stacked bars count a missing value as nothing (no bar), so the bars above it still start on the ones below
  const aligned = useMemo((): uPlot.AlignedData => {
    const values = stacked ? stackValues(data.series, visible, bars) : data.series.map((series) => series.values as (number | null)[]);
    return [data.times as number[], ...values];
  }, [data, stacked, visible, bars]);
  // Stacked bars stand on the visible series below (uPlot bands); stacked lines keep filling down to zero, since a band
  // drops the fill wherever the series below has a gap
  const banded = bars && stacked;

  useEffect(() => {
    const element = container.current;
    if (!element || !UPlot) {
      return undefined;
    }
    const first = dataRef.current.series[0];
    // The sample under the cursor; with bars, the bucket the cursor is in rather than the nearest bucket start
    const indexAt = (u: uPlot): number | null => {
      const left = u.cursor.left;
      if (left === undefined || left < 0) {
        return null;
      }
      return bars ? bucketIndexAt(dataRef.current.times, u.posToVal(left, "x"), bucketMs) : (u.cursor.idx ?? null);
    };
    const options: uPlot.Options = {
      width: Math.max(element.clientWidth, 100),
      height,
      ms: 1,
      legend: { show: false },
      // A drag starts beyond the click tolerance, so a press is either a pick or a zoom, never both
      cursor: { drag: { x: true, y: false, setScale: true, dist: PICK_TOLERANCE_PX + 1 }, points: bars ? { show: false } : { size: 6 } },
      ...(banded ? { bands: stackBands(visibleRef.current) } : {}),
      scales: {
        x: { time: true },
        y: {
          range: (_u, dataMin, dataMax) => {
            // Zero is always in view, with 10% room above the highest value
            const low = min ?? Math.min(0, dataMin ?? 0);
            const top = Math.max(0, dataMax ?? 0) * 1.1;
            const high = max ?? (top > low ? top : low + 1);
            return [low, high];
          }
        }
      },
      axes: [
        { stroke: theme.axis, grid: { stroke: theme.grid, width: 1 }, ticks: { stroke: theme.grid } },
        {
          stroke: theme.axis,
          grid: { stroke: theme.grid, width: 1 },
          ticks: { stroke: theme.grid },
          size: 64,
          values: (_u, splits) => splits.map((value) => (first ? formatMetricValue(value, first.metric) : String(value)))
        }
      ],
      series: [
        {},
        ...dataRef.current.series.map((series, i) => ({
          label: series.label,
          stroke: seriesColor(theme, i),
          width: bars ? 1 : 1.5,
          spanGaps: false,
          points: { show: false },
          show: visibleRef.current[i] !== false,
          ...(bars
            ? // A bar from its time to the right: about bucketMs wide, else the smallest gap between two times
              { paths: barPaths(UPlot, bucketMs), fill: withAlpha(seriesColor(theme, i), 0.75) }
            : stacked
              ? { fill: withAlpha(seriesColor(theme, i), 0.25) }
              : {})
        }))
      ],
      hooks: {
        setSelect: [
          () => {
            userSelected.current = true;
          }
        ],
        setScale: [
          (u, scaleKey) => {
            if (scaleKey !== "x" || !userSelected.current) {
              return;
            }
            userSelected.current = false;
            const xMin = u.scales.x.min;
            const xMax = u.scales.x.max;
            if (xMin !== undefined && xMin !== null && xMax !== undefined && xMax !== null) {
              onZoomRef.current?.({ min: xMin, max: xMax });
            }
          }
        ],
        setCursor: [
          (u) => {
            const index = indexAt(u);
            const left = u.cursor.left;
            const top = u.cursor.top;
            setTooltip(index === null || left === undefined || left < 0 || top === undefined ? null : { index, left, top });
          }
        ]
      }
    };
    const instance = new UPlot(options, aligned, element);
    plot.current = instance;
    appliedVisibility.current = visibleRef.current.map((show) => (show ? "1" : "0")).join("");
    instance.setScale("x", rangeRef.current);
    // A click picks the sample or bucket under it; a press that moved is a drag to zoom
    let pressedAt: number | null = null;
    const onPress = (event: MouseEvent) => {
      pressedAt = event.clientX;
    };
    const onClick = (event: MouseEvent) => {
      const moved = pressedAt === null ? Infinity : Math.abs(event.clientX - pressedAt);
      pressedAt = null;
      const index = moved <= PICK_TOLERANCE_PX ? indexAt(instance) : null;
      const times = dataRef.current.times;
      if (index !== null && times[index] !== undefined) {
        onPickRef.current?.({ index, time: times[index], range: { min: times[index], max: bucketEnd(times, index, bucketMs) } });
      }
    };
    instance.over.addEventListener("mousedown", onPress);
    instance.over.addEventListener("click", onClick);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => instance.setSize({ width: Math.max(element.clientWidth, 100), height }));
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      instance.over.removeEventListener("mousedown", onPress);
      instance.over.removeEventListener("click", onClick);
      instance.destroy();
      plot.current = null;
    };
    // Rebuilt for what uPlot can't change in place: the series, the theme, the style, stacking, the y range and the height
  }, [UPlot, seriesKeys, theme, bars, bucketMs, stacked, min, max, height]);

  // New samples, the range and what is hidden: changed in place, without the zoom hook firing. What is hidden goes
  // first, so the paths built from the new data stand on the right series
  useEffect(() => {
    const instance = plot.current;
    if (!instance) {
      return;
    }
    instance.batch(() => {
      if (appliedVisibility.current !== visibilityKey) {
        appliedVisibility.current = visibilityKey;
        if (banded) {
          instance.delBand(null);
          stackBands(visibleRef.current).forEach((band) => instance.addBand(band));
        }
        visibleRef.current.forEach((show, i) => instance.setSeries(i + 1, { show }, false));
      }
      instance.setData(aligned, false);
      instance.setScale("x", range);
    });
  }, [aligned, range, UPlot, visibilityKey, banded]);

  const toggle = (key: string) =>
    setHidden((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  const isolate = (key: string) =>
    setHidden((current) => {
      const others = data.series.map((series) => series.key).filter((other) => other !== key);
      // Isolated already: show all again
      const isolated = others.every((other) => current.has(other)) && !current.has(key);
      return isolated ? new Set() : new Set(others);
    });

  return (
    <div className="timeseries-chart">
      <div className="timeseries-chart__plot" ref={container}>
        {tooltip !== null && data.times[tooltip.index] !== undefined ? (
          <div
            className="timeseries-chart__tooltip"
            style={{ left: tooltip.left + 12, top: tooltip.top + 12 }}
            role="tooltip"
          >
            <div className="timeseries-chart__tooltip-time">{tooltipTime(data.times[tooltip.index], range, bucketMs)}</div>
            {tooltipRows(data, tooltip.index)
              .filter((row) => !hidden.has(row.key))
              .map((row) => (
                <div key={row.key} className="timeseries-chart__tooltip-row">
                  <span
                    className="timeseries-chart__swatch"
                    style={{ background: seriesColor(theme, data.series.findIndex((series) => series.key === row.key)) }}
                  />
                  <span className="timeseries-chart__tooltip-label">{row.label}</span>
                  <span className="timeseries-chart__tooltip-value">{row.value}</span>
                </div>
              ))}
          </div>
        ) : null}
      </div>
      <div className="timeseries-chart__legend">
        {data.series.map((series, i) => (
          <button
            type="button"
            key={series.key}
            className={`timeseries-chart__legend-item${hidden.has(series.key) ? " timeseries-chart__legend-item--hidden" : ""}`}
            title="Click to hide or show, double-click to show only this"
            onClick={() => toggle(series.key)}
            onDoubleClick={() => isolate(series.key)}
          >
            <span className="timeseries-chart__swatch" style={{ background: seriesColor(theme, i) }} />
            {series.label}
          </button>
        ))}
      </div>
    </div>
  );
}
