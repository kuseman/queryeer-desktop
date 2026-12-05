import type { Disposable } from "../editor/EditorApi.js";

/**
 * Live time series dashboards (since 0.26.0): a tab a plugin opens, which polls the plugin's `sample` function at an
 * interval while it is open and draws line charts, stat tiles and tables from what it returns. The history is kept in
 * memory for the tab's lifetime, up to 1 hour. For a quick look at a server's vital signs, not a monitoring system.
 *
 * A plugin registers a factory per dashboard kind (`context.timeseries.registerDashboard`) and opens dashboards with
 * `context.timeseries.openDashboard(kind, params)`. The tab keeps only the kind and the params, so after a restart it
 * comes back stopped, with a Start button that asks the factory again.
 */

/** How core turns a metric's raw values into what it draws. */
export type MetricKind =
  /** The current value, drawn as it is: connections, cache bytes, queue length, replication lag. */
  | "gauge"
  /** A cumulative total, drawn as its change per second between two samples. Going down (a restart) leaves a gap. */
  | "counter"
  /** Two cumulative totals, drawn as Δnumerator / Δdenominator, e.g. average latency = Δ total time / Δ operations. */
  | "ratio";

/** Rates are shown per second ("ops/s", "MB/s"); values are scaled for display (1.2k, 3.4 GB, 850 µs). */
export type MetricUnit = "count" | "ops" | "bytes" | "ms" | "us" | "s" | "percent";

export type MetricDefinition = {
  /** E.g. `opcounters.query`; the key of its values in a {@link TimeSeriesSample}. */
  id: string;
  /** Shown in legends and tooltips, e.g. "query". */
  label: string;
  kind: MetricKind;
  unit: MetricUnit;
};

export type StatThresholds = {
  warning?: number;
  critical?: number;
  /** True (the default) when values above the thresholds are bad, false when values below them are. */
  higherIsWorse?: boolean;
};

export type PanelDefinition =
  /** A line chart of one or more metrics, every label of each a series of its own. */
  | { kind: "line"; title: string; metrics: string[]; stacked?: boolean; min?: number; max?: number }
  /** The latest value of one metric, large, with a sparkline of the window; the first label when it has several. */
  | { kind: "stat"; title: string; metric: string; thresholds?: StatThresholds }
  /**
   * The latest value of one metric on an arc from `min` (default 0) to `max`, e.g. a percentage; next to the stat
   * tiles. The thresholds colour it like a stat and are marked on the arc.
   */
  | { kind: "dial"; title: string; metric: string; min?: number; max: number; thresholds?: StatThresholds }
  /** The latest table of a sample (`TimeSeriesSample.tables[table]`), replaced on each poll. */
  | { kind: "table"; title: string; table: string; maxRows?: number };

/** A metric's value in a sample: a number, a ratio's two totals, or null when it isn't available now. */
export type MetricValue = number | { numerator: number; denominator: number } | null;

/** What one poll returns. */
export type TimeSeriesSample = {
  /** Epoch ms, ideally the server's own clock: rates are computed from these times, not from when the poll ran. */
  time: number;
  /** By metric id: a value, or values by label (e.g. by replica set member `host:port`). A metric left out has no value. */
  values: Record<string, MetricValue | Record<string, MetricValue>>;
  /** Tables by name, for `table` panels. */
  tables?: Record<string, TimeSeriesTable>;
};

export type TimeSeriesTable = { columns: string[]; rows: unknown[][] };

export type DashboardDefinition = {
  /** The tab's title; say what it is a dashboard of, e.g. "MongoDB: shop-prod (Overview)". */
  title: string;
  /**
   * The tab looks like a file of this MIME type: its icon, and its colour from Settings → Files. E.g. the plugin's
   * query files, so its dashboards are told apart from other plugins'. Default: a dashboard's own.
   */
  mimeType?: string;
  /** The default poll interval, at least 1000; the user can pick another. */
  intervalMs: number;
  /** The initial time window, default 15 minutes; the user can pick 5 minutes, 15 minutes or 1 hour. */
  windowMs?: number;
  metrics: MetricDefinition[];
  /** In reading order; stat tiles go first in a row, then charts and tables, two per row when there is room. */
  panels: PanelDefinition[];
  /**
   * Takes one sample, e.g. with `context.backend.invoke(action, payload, { signal })`. Core calls it one at a time,
   * aborts `signal` when the tab closes, the user pauses, or it takes longer than 3 intervals, and ignores what an
   * aborted call returns. A rejection is shown on the dashboard, and polling backs off until a sample succeeds.
   */
  sample: (signal: AbortSignal) => Promise<TimeSeriesSample>;
};

/**
 * Makes a dashboard from the params it was opened with, also after a restart. Throwing (e.g. the connection is gone)
 * shows the error in the tab.
 */
export type DashboardFactory = (params: DashboardParams) => DashboardDefinition | Promise<DashboardDefinition>;

/** Plain JSON, e.g. `{ connectionId }`: kept with the tab to make the dashboard again after a restart. */
export type DashboardParams = Record<string, string | number | boolean | null>;

/** One line of a {@link TimeSeriesChartProps} chart: values as drawn (rates already derived), aligned with its times. */
export type TimeSeriesChartSeries = {
  key: string;
  label: string;
  /** Formats the axis and the tooltip: a `counter` is shown per second. */
  metric: Pick<MetricDefinition, "kind" | "unit">;
  /** Null is a gap. */
  values: readonly (number | null)[];
};

/** What the user clicked in a {@link TimeSeriesChartProps} chart: a sample, or with bars the bucket it falls in. */
export type TimeSeriesChartPick = {
  /** Into `data.times` and each series' values. */
  index: number;
  time: number;
  /** Its span: `time` to `time + bucketMs`, else to the next time (the last: as long as the one before). */
  range: { min: number; max: number };
};

/**
 * `components.TimeSeriesChart`: the dashboards' chart, for a chart inside a plugin's own view, e.g. the histogram of
 * a log search. It draws what it is given (it doesn't poll or derive rates), with the theme's colours, a legend, a
 * tooltip, drag to zoom and click to pick.
 */
export type TimeSeriesChartProps = {
  data: { times: readonly number[]; series: TimeSeriesChartSeries[] };
  /** The time range shown, epoch ms. With bars, up to the end of the last bucket, so it shows whole. */
  range: { min: number; max: number };
  /**
   * `line` (the default), or `bars`: one bar per time, starting at it, e.g. the buckets of a date histogram keyed by
   * their start; about `bucketMs` wide, else as wide as the smallest gap between two times. Stacked, a null is no bar.
   */
  style?: "line" | "bars";
  /** Each time is the start of a bucket this long: the tooltip shows its span, and a pick its range. */
  bucketMs?: number;
  /** Series on top of each other, each drawn from the one below it: e.g. hits broken down by a field's values. */
  stacked?: boolean;
  min?: number;
  max?: number;
  /** In pixels, default 180; the width follows the container. */
  height?: number;
  /** The user dragged out a time range; the chart already shows it. */
  onZoom?: (range: { min: number; max: number }) => void;
  /** The user clicked a sample, or with bars a bucket (not a drag). */
  onPick?: (pick: TimeSeriesChartPick) => void;
};

export type TimeSeriesRegistry = {
  /** Registers the factory of this plugin's dashboards of `kind`. */
  registerDashboard: (kind: string, factory: DashboardFactory) => Disposable;
  /**
   * Opens a dashboard of one of this plugin's kinds, or focuses its tab when the same kind and params are open
   * already. It starts polling at once. Rejects when no factory is registered for `kind`.
   */
  openDashboard: (kind: string, params?: DashboardParams) => Promise<void>;
};
