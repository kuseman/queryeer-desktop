import type { DashboardDefinition, PanelDefinition } from "@queryeer/api/plugin/TimeSeries";
import { useMemo, useState, useSyncExternalStore } from "react";
import { liveRange, panelData, toCsv } from "./chart-data";
import { INTERVALS_MS, WINDOWS_MS, type DashboardSession } from "./dashboard-session";
import { DialTile } from "./DialTile";
import { StatTile } from "./StatTile";
import { TablePanel } from "./TablePanel";
import { TimeSeriesChart } from "./TimeSeriesChart";

type Range = { min: number; max: number };

const windowLabel = (ms: number) => (ms >= 60 * 60_000 ? `${ms / (60 * 60_000)} h` : `${ms / 60_000} min`);
const intervalLabel = (ms: number) => (ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${ms / 1000} s`);

/** A dashboard tab: what its session holds, and the buttons that drive it. */
export function DashboardEditor({ session, copyText }: { session: DashboardSession; copyText: (text: string) => Promise<void> }): JSX.Element {
  useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot
  );
  const definition = session.definition;

  if (session.phase === "idle" || session.phase === "loading" || session.phase === "failed" || !definition) {
    return (
      <div className="timeseries-dashboard timeseries-dashboard--empty">
        <div className="timeseries-dashboard__start">
          <div className="timeseries-dashboard__start-title">{session.descriptor.title ?? "Dashboard"}</div>
          {session.phase === "failed" ? (
            <div className="timeseries-dashboard__failure" role="alert">
              {session.failure}
            </div>
          ) : (
            <div className="timeseries-dashboard__hint">Polls while it is open. Its history is kept in memory only, so it starts empty.</div>
          )}
          <button type="button" className="timeseries-button timeseries-button--primary" disabled={session.phase === "loading"} onClick={() => void session.start()}>
            {session.phase === "loading" ? "Starting…" : session.phase === "failed" ? "Try again" : "Start"}
          </button>
        </div>
      </div>
    );
  }
  return <LiveDashboard session={session} definition={definition} copyText={copyText} />;
}

function LiveDashboard({ session, definition, copyText }: { session: DashboardSession; definition: DashboardDefinition; copyText: (text: string) => Promise<void> }): JSX.Element {
  const store = session.store;
  // A dragged-out range stops following the newest samples until "Live"
  const [zoom, setZoom] = useState<Range | null>(null);
  const revision = store?.revision ?? 0;
  const times = store?.times ?? [];
  const range = useMemo<Range>(
    () => zoom ?? liveRange(times, session.windowMs, Date.now()),
    [zoom, revision, session.windowMs]
  );
  const intervals = [...new Set([definition.intervalMs, ...INTERVALS_MS])].sort((a, b) => a - b);
  // The dashboard's own window too, when it isn't one of the usual ones
  const windows = [...new Set([definition.windowMs ?? session.windowMs, ...WINDOWS_MS])].sort((a, b) => a - b);
  // Stat tiles and dials in a row at the top, in the dashboard's order
  const stats = definition.panels.filter((panel): panel is Extract<PanelDefinition, { kind: "stat" | "dial" }> => panel.kind === "stat" || panel.kind === "dial");
  const others = definition.panels.filter((panel): panel is Extract<PanelDefinition, { kind: "line" | "table" }> => panel.kind === "line" || panel.kind === "table");

  return (
    <div className="timeseries-dashboard">
      <div className="timeseries-dashboard__toolbar">
        <span className="timeseries-dashboard__title">{definition.title}</span>
        <span className={`timeseries-dashboard__status${session.busy ? " timeseries-dashboard__status--busy" : ""}`}>
          {session.running ? (session.lastSuccessAt ? `Updated ${new Date(session.lastSuccessAt).toLocaleTimeString()}` : "Waiting for the first sample") : "Paused"}
        </span>
        <span className="timeseries-dashboard__spacer" />
        {zoom ? (
          <button type="button" className="timeseries-button" onClick={() => setZoom(null)} title="Follow the newest samples again">
            Live
          </button>
        ) : null}
        <label className="timeseries-dashboard__field">
          Window
          <select
            value={session.windowMs}
            onChange={(event) => {
              setZoom(null);
              session.setWindow(Number(event.target.value));
            }}
          >
            {windows.map((ms) => (
              <option key={ms} value={ms}>
                {windowLabel(ms)}
              </option>
            ))}
          </select>
        </label>
        <label className="timeseries-dashboard__field">
          Every
          <select value={session.intervalMs} onChange={(event) => session.setInterval(Number(event.target.value))}>
            {intervals.map((ms) => (
              <option key={ms} value={ms}>
                {intervalLabel(ms)}
              </option>
            ))}
          </select>
        </label>
        {session.running ? (
          <button type="button" className="timeseries-button" onClick={() => session.pause()} title="Stop polling, keep the history">
            Pause
          </button>
        ) : (
          <button type="button" className="timeseries-button" onClick={() => void session.start()}>
            Resume
          </button>
        )}
        <button type="button" className="timeseries-button" onClick={() => session.clear()} title="Drop the history">
          Clear
        </button>
      </div>
      {session.error ? (
        <div className="timeseries-dashboard__error" role="alert">
          {session.error.message}
          <span className="timeseries-dashboard__error-since">
            {session.lastSuccessAt ? ` · last sample ${new Date(session.lastSuccessAt).toLocaleTimeString()}` : " · no sample yet"}
          </span>
        </div>
      ) : null}
      <div className="timeseries-dashboard__body">
        {stats.length > 0 && store ? (
          <div className="timeseries-dashboard__stats">
            {stats.map((panel, i) =>
              panel.kind === "dial" ? (
                <DialTile
                  key={`${panel.title}-${i}`}
                  title={panel.title}
                  series={panelData(store, [panel.metric]).series[0]}
                  min={panel.min ?? 0}
                  max={panel.max}
                  {...(panel.thresholds ? { thresholds: panel.thresholds } : {})}
                />
              ) : (
                <StatTile
                  key={`${panel.title}-${i}`}
                  title={panel.title}
                  series={panelData(store, [panel.metric]).series[0]}
                  times={store.times}
                  range={range}
                  {...(panel.thresholds ? { thresholds: panel.thresholds } : {})}
                />
              )
            )}
          </div>
        ) : null}
        <div className="timeseries-dashboard__grid">
          {store
            ? others.map((panel, i) => (
                <Panel key={`${panel.title}-${i}`} panel={panel} session={session} range={range} onZoom={setZoom} copyText={copyText} />
              ))
            : null}
        </div>
      </div>
    </div>
  );
}

function Panel({
  panel,
  session,
  range,
  onZoom,
  copyText
}: {
  panel: Extract<PanelDefinition, { kind: "line" | "table" }>;
  session: DashboardSession;
  range: Range;
  onZoom: (range: Range) => void;
  copyText: (text: string) => Promise<void>;
}): JSX.Element | null {
  const store = session.store;
  const revision = store?.revision ?? 0;
  const metricIds = panel.kind === "line" ? panel.metrics : undefined;
  const data = useMemo(() => (store && metricIds ? panelData(store, metricIds) : undefined), [store, revision, metricIds?.join("\u0000")]);
  const [copied, setCopied] = useState(false);
  if (!store) {
    return null;
  }
  return (
    <section className="timeseries-panel">
      <header className="timeseries-panel__header">
        <span className="timeseries-panel__title">{panel.title}</span>
        {data ? (
          <button
            type="button"
            className="timeseries-panel__action"
            title="Copy the visible data as CSV"
            onClick={() =>
              void copyText(toCsv(data, range)).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              })
            }
          >
            {copied ? "Copied" : "Copy CSV"}
          </button>
        ) : null}
      </header>
      {panel.kind === "line" && data ? (
        <TimeSeriesChart
          data={data}
          range={range}
          {...(panel.stacked !== undefined ? { stacked: panel.stacked } : {})}
          {...(panel.min !== undefined ? { min: panel.min } : {})}
          {...(panel.max !== undefined ? { max: panel.max } : {})}
          onZoom={onZoom}
        />
      ) : panel.kind === "table" ? (
        <TablePanel table={store.table(panel.table)} {...(panel.maxRows !== undefined ? { maxRows: panel.maxRows } : {})} />
      ) : null}
    </section>
  );
}
