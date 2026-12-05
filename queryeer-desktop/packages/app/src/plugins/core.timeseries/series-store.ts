import type { MetricDefinition, MetricValue, TimeSeriesSample, TimeSeriesTable } from "@queryeer/api/plugin/TimeSeries";

/** The longest time window the user can pick: history older than this is dropped. */
export const RETENTION_MS = 60 * 60_000;
/** No sample for this many intervals draws a gap. */
export const GAP_INTERVALS = 2.5;

/** One metric for one label, as drawn. */
export type SeriesInfo = {
  /** `metricId`, or `metricId` and the label separated by NUL. */
  key: string;
  metric: MetricDefinition;
  /** Undefined for a metric reported without labels. */
  label?: string;
};

type Raw = { time: number; value: number } | { time: number; numerator: number; denominator: number };

export const seriesKey = (metricId: string, label?: string): string => (label === undefined ? metricId : `${metricId}\u0000${label}`);

/**
 * The history of a dashboard: what core draws, derived from the raw samples. Rows are aligned on the sample times, as
 * uPlot wants them: every series has a value (or null) at every time. Counters become rates per second and ratios
 * Δnumerator / Δdenominator, both from the samples' own times; a counter that goes down, a ratio whose denominator
 * didn't move, and the first sample of a series have no point. A sample later than 2.5 intervals after the previous
 * one is preceded by a row of nulls, so the lines show the gap.
 */
export class SeriesStore {
  private readonly metrics: MetricDefinition[];
  private readonly metricsById: Map<string, MetricDefinition>;
  private readonly retentionMs: number;
  private timeColumn: number[] = [];
  private readonly columns = new Map<string, (number | null)[]>();
  private readonly seriesByKey = new Map<string, SeriesInfo>();
  private readonly previous = new Map<string, Raw>();
  private latestTables: Record<string, TimeSeriesTable> = {};
  /** The interval when the last sample came: a gap is judged by it, so lowering the interval doesn't make one. */
  private lastIntervalMs: number | undefined;
  private revisionCounter = 0;

  public constructor(metrics: MetricDefinition[], retentionMs: number = RETENTION_MS) {
    this.metrics = metrics;
    this.metricsById = new Map(metrics.map((metric) => [metric.id, metric]));
    this.retentionMs = retentionMs;
  }

  /** Adds a sample; false (and nothing changes) when it isn't newer than the last one. */
  public add(sample: TimeSeriesSample, intervalMs: number): boolean {
    const last = this.timeColumn.length > 0 ? this.timeColumn[this.timeColumn.length - 1] : undefined;
    if (!Number.isFinite(sample.time) || (last !== undefined && sample.time <= last)) {
      return false;
    }
    const gapIntervalMs = Math.max(intervalMs, this.lastIntervalMs ?? intervalMs);
    if (last !== undefined && sample.time - last > GAP_INTERVALS * gapIntervalMs) {
      this.appendRow(last + gapIntervalMs, new Map());
    }
    this.lastIntervalMs = intervalMs;
    const row = new Map<string, number | null>();
    for (const metric of this.metrics) {
      const reported = sample.values[metric.id];
      for (const [label, value] of entries(metric, reported)) {
        const key = seriesKey(metric.id, label);
        this.ensureSeries(key, metric, label);
        row.set(key, this.derive(key, metric, value, sample.time));
      }
    }
    // A series the sample left out isn't available now: its next value starts afresh
    for (const key of this.seriesByKey.keys()) {
      if (!row.has(key)) {
        this.previous.delete(key);
      }
    }
    this.appendRow(sample.time, row);
    if (sample.tables) {
      this.latestTables = sample.tables;
    }
    this.trim(sample.time);
    this.forgetSilentSeries(row);
    this.revisionCounter++;
    return true;
  }

  /** Drops the history, keeping the series known so far. */
  public clear(): void {
    this.timeColumn = [];
    for (const key of this.columns.keys()) {
      this.columns.set(key, []);
    }
    this.previous.clear();
    this.latestTables = {};
    this.lastIntervalMs = undefined;
    this.revisionCounter++;
  }

  /** Raised by every change, for memoizing what is drawn. */
  public get revision(): number {
    return this.revisionCounter;
  }

  public get times(): readonly number[] {
    return this.timeColumn;
  }

  /** The series of `metricIds`, in their order, each metric's labels in the order they first appeared. */
  public series(metricIds?: readonly string[]): SeriesInfo[] {
    const ids = metricIds ?? this.metrics.map((metric) => metric.id);
    const all = [...this.seriesByKey.values()];
    return ids.flatMap((id) => all.filter((series) => series.metric.id === id));
  }

  /** Aligned with {@link times}; empty for an unknown series. */
  public values(key: string): readonly (number | null)[] {
    return this.columns.get(key) ?? [];
  }

  /** The newest non-null value of the series, with its time. */
  public latest(key: string): { time: number; value: number } | undefined {
    const column = this.columns.get(key);
    if (!column) {
      return undefined;
    }
    for (let i = column.length - 1; i >= 0; i--) {
      const value = column[i];
      if (value !== null) {
        return { time: this.timeColumn[i], value };
      }
    }
    return undefined;
  }

  public table(name: string): TimeSeriesTable | undefined {
    return this.latestTables[name];
  }

  public metric(id: string): MetricDefinition | undefined {
    return this.metricsById.get(id);
  }

  private ensureSeries(key: string, metric: MetricDefinition, label: string | undefined): void {
    if (this.seriesByKey.has(key)) {
      return;
    }
    this.seriesByKey.set(key, label === undefined ? { key, metric } : { key, metric, label });
    // Backfilled: the series didn't exist at the earlier times
    this.columns.set(key, new Array<number | null>(this.timeColumn.length).fill(null));
  }

  private derive(key: string, metric: MetricDefinition, value: MetricValue, time: number): number | null {
    const raw = toRaw(metric, value, time);
    const previous = this.previous.get(key);
    if (raw === undefined) {
      this.previous.delete(key);
      return null;
    }
    this.previous.set(key, raw);
    if (metric.kind === "gauge") {
      return "value" in raw ? raw.value : null;
    }
    if (previous === undefined) {
      return null;
    }
    if (metric.kind === "counter" && "value" in raw && "value" in previous) {
      const delta = raw.value - previous.value;
      // Going down: a restart or a reset, not a negative rate
      return delta < 0 ? null : delta / ((raw.time - previous.time) / 1000);
    }
    if (metric.kind === "ratio" && "numerator" in raw && "numerator" in previous) {
      const numerator = raw.numerator - previous.numerator;
      const denominator = raw.denominator - previous.denominator;
      return numerator < 0 || denominator <= 0 ? null : numerator / denominator;
    }
    return null;
  }

  private appendRow(time: number, row: Map<string, number | null>): void {
    this.timeColumn.push(time);
    for (const [key, column] of this.columns) {
      column.push(row.get(key) ?? null);
    }
  }

  /**
   * Forgets a series that has no point left in the history and wasn't in the latest sample, e.g. a replica set member
   * that was removed: it leaves the legend, and series don't pile up over a long session.
   */
  private forgetSilentSeries(latest: ReadonlyMap<string, number | null>): void {
    for (const [key, column] of this.columns) {
      if (!latest.has(key) && column.every((value) => value === null)) {
        this.columns.delete(key);
        this.seriesByKey.delete(key);
        this.previous.delete(key);
      }
    }
  }

  private trim(newest: number): void {
    const oldest = newest - this.retentionMs;
    let drop = 0;
    while (drop < this.timeColumn.length && this.timeColumn[drop] < oldest) {
      drop++;
    }
    if (drop > 0) {
      this.timeColumn.splice(0, drop);
      for (const column of this.columns.values()) {
        column.splice(0, drop);
      }
    }
  }
}

/** A metric's reported value or values, by label (undefined for an unlabelled one). */
function entries(metric: MetricDefinition, reported: MetricValue | Record<string, MetricValue> | undefined): [string | undefined, MetricValue][] {
  if (reported === undefined) {
    return [];
  }
  if (reported === null || typeof reported === "number" || (metric.kind === "ratio" && isRatio(reported))) {
    return [[undefined, reported as MetricValue]];
  }
  return Object.entries(reported as Record<string, MetricValue>);
}

function isRatio(value: unknown): value is { numerator: number; denominator: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { numerator?: unknown }).numerator === "number" &&
    typeof (value as { denominator?: unknown }).denominator === "number"
  );
}

function toRaw(metric: MetricDefinition, value: MetricValue, time: number): Raw | undefined {
  if (metric.kind === "ratio") {
    return isRatio(value) && Number.isFinite(value.numerator) && Number.isFinite(value.denominator)
      ? { time, numerator: value.numerator, denominator: value.denominator }
      : undefined;
  }
  return typeof value === "number" && Number.isFinite(value) ? { time, value } : undefined;
}
