# Time Series Dashboards Spec (`core.timeseries`)

**Status:** built for Queryeer 0.26 (#244), 2026-12-05. Proposed in queryeer-desktop-plugins `specs/core-timeseries.md` (API-GAPS F25), where its open questions were decided on 2026-11-30; this document replaces it. The MongoDB overview is its first user, built against the 0.26 snapshot before 0.26 is released. The plugin guide's §7.17 shows how a plugin uses it.

## Why

A quick live view of a server's vital signs, next to Grafana, without leaving Queryeer: open for minutes while you watch a deploy, a load test or an incident. Not a monitoring system.

First users: MongoDB's cluster overview, then Elasticsearch's cluster health. Two plugins drawing their own charts would duplicate a chart library, rate maths, polling and theming, and look different. `CORE_BOUNDARY.md` already treats charting as something core provides, and core had no chart of values over time (`core.graph` draws query plans).

## Goals and non-goals

Goals:
- A dashboard tab that a plugin opens: panels of line charts, stat tiles and tables.
- Polled at an interval while the tab is open, with up to 1 hour of history in memory.
- Core does the rates: a plugin reports raw counters as servers expose them.
- Both themes, small sizes, and dozens of series without slowing the app.

Not in v1:
- History across restarts or after the tab closes.
- Alerting.
- User-built dashboards: the plugin defines the panels; the user picks a window and an interval and can hide series.
- Charts of query results (an `output.chart`); the data contract is meant to be reusable for it, with the same chart library.
- Push from the backend (see [Later](#later)).
- Pausing a hidden tab: a hidden tab keeps polling, so its history has no hole when you come back.

## API (`@queryeer/api/plugin/TimeSeries`)

```ts
context.timeseries.registerDashboard(kind: string, factory: DashboardFactory): Disposable
context.timeseries.openDashboard(kind: string, params?: DashboardParams): Promise<void>
context.components.TimeSeriesChart   // ComponentType<TimeSeriesChartProps>

type DashboardFactory = (params: DashboardParams) => DashboardDefinition | Promise<DashboardDefinition>;
type DashboardParams = Record<string, string | number | boolean | null>;   // plain JSON, kept with the tab

type DashboardDefinition = {
  title: string;               // what it is of, e.g. "MongoDB: shop-prod (Overview)"
  mimeType?: string;           // the tab takes this type's icon and colour, e.g. the plugin's query files
  intervalMs: number;          // at least 1000; the user can pick another
  windowMs?: number;           // default 15 minutes
  metrics: MetricDefinition[]; // { id, label, kind: "gauge" | "counter" | "ratio", unit }
  panels: PanelDefinition[];   // line, stat, dial, table
  sample: (signal: AbortSignal) => Promise<TimeSeriesSample>;
};

type TimeSeriesSample = {
  time: number;                // epoch ms, ideally the server's clock
  values: Record<string, MetricValue | Record<string, MetricValue>>;  // a value, or values by label
  tables?: Record<string, { columns: string[]; rows: unknown[][] }>;
};
type MetricValue = number | { numerator: number; denominator: number } | null;
```

Kinds are per plugin: two plugins may both register `overview`. A plugin reads its samples from its own backend through `context.backend.invoke(action, payload, { signal })` (a plugin action, §5.5.1), so dashboards need no backend or protocol change. `invoke` takes a `signal` since 0.26: it stops waiting (rejecting with code `ABORTED`), and the backend action isn't cancelled, as with `timeoutMs`.

Changed from the proposal: the definition has no `id` and `openDashboard` takes a kind and params (decided 2026-11-30, so a restored tab can make its definition again), and it returns a promise rather than a `Disposable`: the user closes the tab.

### Metric kinds

| Kind | Plugin reports | Core draws |
|---|---|---|
| `gauge` | the current value | the value |
| `counter` | a cumulative total | change per second between two samples |
| `ratio` | two cumulative totals | Δnumerator / Δdenominator |

- The first sample of a series has no rate.
- A counter that goes down (a restart, a reset) has no point there and starts again from the new value; a ratio whose totals go down likewise.
- A ratio whose denominator didn't move has no point, not 0 or infinity.
- Rates use the samples' own times, not the poll schedule, so a late poll doesn't spike.
- `null`, or a metric left out of a sample, has no point; a counter starts afresh after it.
- A series per label, e.g. per replica set member; a label that appears later is a new series, empty before.

### Panels

- `line`: one or more metrics, every label of each a series; `stacked`, and fixed `min`/`max`.
- `stat`: the latest value of one metric, large, with a sparkline of the window; `thresholds` (`warning`, `critical`, `higherIsWorse`, default true) colour it with the theme's warning and error colours.
- `dial`: the latest value of one metric on a 240° arc from `min` (default 0) to `max`, clamped, with the value in the middle; the same `thresholds` as `stat` colour it and are marked on the arc. Next to the stat tiles. For a value with a known range: a percentage, a fill level. A `max` not above `min` fails the dashboard. Added 2026-12-05.
- `table`: the latest `tables[name]` of a sample, replaced on each poll, `maxRows` default 20.

A panel naming a metric the dashboard doesn't define fails the dashboard with that message, rather than drawing an empty chart.

## The tab

A dashboard is a virtual tab like Observability's, not a file:

- **URI:** `timeseries://dashboard/<pluginId>/<kind>?<params>`, the params sorted, so opening the same dashboard again focuses its tab (`fileMediator.openFile` dedupes by URI).
- **What it keeps:** `{ pluginId, kind, params, title, mimeType }` in the tab's `persistentViewState` (`core.timeseries`), which the workspace saves and reopens. The title and MIME type are updated from the definition, so a restored tab shows them before Start.
- **Its look:** a definition's `mimeType` gives the tab that type's icon and its colour from Settings → Files (a tab header style after core.files', returning the new `TabHeaderStyle.icon`), so a plugin's dashboards look like its query files. Without it, a dashboard's own.
- **Restore:** the tab comes back stopped (`idle`), with a Start button that asks the factory again. A factory that isn't registered (the plugin is disabled or gone), or that throws, shows why, with "Try again".
- **No save prompt:** the MIME type `application/x-queryeer-dashboard` is only `viewable`, content category `binary`; nothing marks it dirty.
- **A session per tab** (`DashboardSession`) holds the definition, the history (`SeriesStore`) and the polling (`Poller`) outside React, so a tab that isn't shown keeps polling. It is disposed when the tab closes (the files subscription no longer lists it).

## Lifecycle

- `openDashboard` opens or focuses the tab and starts it; Start does the same for a restored one.
- **One poll at a time:** a poll still running when the next one is due isn't doubled; the next is on the following tick. No sample for 2.5 intervals draws a gap.
- **Errors:** a failed sample shows in a strip with when the last one succeeded, and polling backs off: 2×, 4×… the interval, at most 1 minute, back to normal on the next success. Polling never stops by itself.
- **Abort:** `signal` aborts when the tab closes, the user pauses, and after 3 intervals without an answer. The timeout races the sample, so a sample function that ignores its signal can't stop polling; what an aborted sample returns is ignored.
- **Pause / Resume** keeps the history; the pause shows as a gap. **Clear** drops it.
- **Memory:** history is kept for the longest window, 1 hour. At 1 s and 50 series that is 180,000 points, a few MB.
- **Interval:** the dashboard's, 1 s, 5 s or 15 s, from the next wait. A gap is judged by the longer of the old and the new interval, so lowering it doesn't break the lines.
- **Window:** the dashboard's own (1 minute to 1 hour) is offered next to 5 min, 15 min and 1 h.
- **Labels that stop:** a series that wasn't in the latest sample and has no point left in the history is forgotten (a removed replica set member leaves the legend).
- **The plugin goes:** when a plugin's factory is disposed (the plugin deactivates), its open dashboards stop polling and say so; Start makes the definition again once it is back.
- **Connection changes:** not core's concern; a plugin that rebinds opens another dashboard (other params).

## Rendering

- **uPlot** (MIT, ~50 KB), drawing on canvas: cheap with many points and frequent updates. Loaded when the first chart shows, which also keeps it out of startup.
- **Windows:** 5 min, 15 min, 1 h. Live mode follows the newest sample; dragging out a range zooms and stops following until "Live".
- **Tooltip:** one for the time under the cursor, every visible series with its formatted value.
- **Legend:** click hides or shows a series, double-click shows only it (again: all).
- **Values:** scaled per unit (1.2k ops/s, 3.4 MB/s, 850 µs, 42%); a counter's unit is per second.
- **Theme:** `--chart-series-1` … `-8` in the built-in themes; axes and grid from `--text-1` and `--border`. A custom theme without the series variables keeps those of the theme applied before it, because applying a theme sets its variables without removing others; a fallback palette by `color-scheme` only applies when none were ever set. Charts are rebuilt when a colour changes (not on every settings change).
- **Layout:** stat tiles and dials in a row at the top, then charts and tables, two per row from 820 px of editor width (a container query), one below.
- **Bars and picks (for plugins' own charts):** added 2026-12-05 for Elasticsearch's Discover histogram; dashboards' panels stay lines.
  - `style: "bars"`: a bar per time, starting at it (keyed by the bucket's start, like a date histogram). With `bucketMs` a bar is 0.9 of a bucket wide (uPlot `disp` in scale units), so a lone bucket or buckets with empty ones left out keep their width; without it, 0.9 of the smallest gap between two times.
  - Stacked bars stand on the visible series below them (uPlot bands, changed together with the data when a series is hidden), and a `null` in a stacked bar series is no bar rather than a gap the bars above fall through. Stacked lines keep filling down to zero, since a band drops the fill wherever the series below has a gap.
  - `bucketMs`: the tooltip shows the bucket's span; with the date unless all of the range shown is today.
  - `onPick`: a click on the bucket under the cursor (not the nearest start), with its range. uPlot's drag starts beyond the 3 px click tolerance, so a press either picks or zooms.
- **Copy CSV:** a panel's visible data, an ISO time and each series' value per row, gap rows left out.

## Later

- **Push:** a backend `TimeSeriesPublisher` sending samples on a subscription, and `DashboardDefinition.source: { action, payload }` as an alternative to `sample`, for change streams or samples faster than the frontend should poll. The sample shape stays, so panels don't change.
- **Saved dashboards** (`.qdash`) would need that declarative source instead of a function.
- **`output.chart`:** a chart of a query result's columns, on the same chart.
- **Pause when hidden:** a dashboard setting, if a server is expensive to sample.

## Code

`packages/app/src/plugins/core.timeseries/`: `series-store.ts` (rates, labels, gaps, retention), `poller.ts` (one at a time, backoff, abort), `dashboard-session.ts`, `dashboard-registry.ts` (factories, URIs, `context.timeseries`), `format.ts`, `chart-data.ts`, `TimeSeriesChart.tsx`, `StatTile.tsx`, `DialTile.tsx`, `TablePanel.tsx`, `DashboardEditor.tsx`, `plugin.tsx`. Tests sit next to each.
