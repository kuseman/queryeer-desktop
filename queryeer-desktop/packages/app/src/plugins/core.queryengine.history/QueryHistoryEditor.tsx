import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { connectionLabel, filterQueryHistory, formatDuration, formatStartedAt, resultSetLines, rowsSummary, sqlSummary } from "./model";
import {
  MAX_PREVIEW_PERCENT,
  MIN_PREVIEW_PERCENT,
  setQueryHistoryPreviewPercent,
  useQueryHistoryEntries,
  useQueryHistoryViewState
} from "./view-state";
import { Button } from "../../renderer/components/Controls";
import { useQueryHistoryToolbarActions } from "./toolbar-actions";

export type QueryHistoryActions = {
  /** Shows the run's file: its tab while it is open, else the saved file opened again. */
  goToFile: (entry: QueryHistoryListEntry) => Promise<void>;
  /** Whether the run's file can be shown: open, or saved. */
  canGoToFile: (entry: QueryHistoryListEntry) => boolean;
  openInNewTab: (entry: QueryHistoryListEntry) => Promise<void>;
  copySql: (entry: QueryHistoryListEntry) => Promise<void>;
  showPlan: (entry: QueryHistoryListEntry) => Promise<void>;
  remove: (entries: QueryHistoryListEntry[]) => Promise<void>;
};

const INTENT_LABELS: Record<QueryHistoryListEntry["intent"], string> = {
  query: "",
  "plan.estimated": "Estimated plan",
  "plan.actual": "Actual plan"
};

/** The query history: a table of runs with a preview of the selected run's SQL. */
const systemNow = () => Date.now();

export function QueryHistoryEditor({ actions, now = systemNow }: { actions: QueryHistoryActions; now?: () => number }) {
  const { entries, loaded, error } = useQueryHistoryEntries();
  const { filter, scopeFile, previewPercent } = useQueryHistoryViewState();
  const splitRef = useRef<HTMLDivElement>(null);
  const nowMs = now();
  // The date range takes the time when the entries or filter change, not on every render
  const visible = useMemo(
    () => filterQueryHistory(entries, filter, { file: scopeFile, nowMs: now() }),
    [entries, filter, scopeFile, now]
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  /** The row last clicked or moved to: what Enter and the actions act on, and where the arrow keys go on from. */
  const [focusId, setFocusId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Keep only what is still shown
  useEffect(() => {
    setSelectedIds((current) => {
      const kept = current.filter((id) => visible.some((entry) => entry.id === id));
      return kept.length === current.length ? current : kept;
    });
  }, [visible]);

  const selected = visible.filter((entry) => selectedIds.includes(entry.id));
  const focused = selected.find((entry) => entry.id === focusId) ?? selected[selected.length - 1];
  const contributed = useQueryHistoryToolbarActions();

  const run = (action: () => Promise<void>) => {
    setActionError(null);
    action().catch((failure: unknown) => setActionError(failure instanceof Error ? failure.message : String(failure)));
  };

  /** Double-click and Enter: the run's file, or its SQL in a new tab when the file was never saved and is closed. */
  const openDefault = (entry: QueryHistoryListEntry) =>
    actions.canGoToFile(entry) ? actions.goToFile(entry) : actions.openInNewTab(entry);

  const select = (entry: QueryHistoryListEntry, event: MouseEvent | KeyboardEvent) => {
    setFocusId(entry.id);
    if (event.shiftKey && anchorId) {
      const from = visible.findIndex((item) => item.id === anchorId);
      const to = visible.findIndex((item) => item.id === entry.id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelectedIds(visible.slice(start, end + 1).map((item) => item.id));
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      setSelectedIds((current) => (current.includes(entry.id) ? current.filter((id) => id !== entry.id) : [...current, entry.id]));
    } else {
      setSelectedIds([entry.id]);
    }
    setAnchorId(entry.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Delete" && selected.length > 0) {
      event.preventDefault();
      run(() => actions.remove(selected));
      return;
    }
    if (event.key === "Enter" && focused) {
      event.preventDefault();
      run(() => openDefault(focused));
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = focused ? visible.findIndex((item) => item.id === focused.id) : -1;
      const next = visible[Math.min(visible.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) {
        select(next, event);
      }
    }
  };

  return (
    <div className="qh-editor">
      <div className="qh-toolbar" role="toolbar" aria-label="Query history actions">
        <span className="qh-count">
          {loaded ? `${visible.length} of ${entries.length} runs` : "Loading…"}
        </span>
        <span className="qh-toolbar-spacer" />
        <Button
          size="small"
          disabled={!focused || !actions.canGoToFile(focused)}
          title={focused && !actions.canGoToFile(focused) ? "The run's file was never saved and is closed" : undefined}
          onClick={() => focused && run(() => actions.goToFile(focused))}
        >
          Go to File
        </Button>
        <Button size="small" disabled={!focused} onClick={() => focused && run(() => actions.openInNewTab(focused))}>
          Open in New Tab
        </Button>
        <Button size="small" disabled={!focused} onClick={() => focused && run(() => actions.copySql(focused))}>
          Copy SQL
        </Button>
        <Button size="small" disabled={!focused?.plansKept} onClick={() => focused && run(() => actions.showPlan(focused))}>
          Show Plan
        </Button>
        {contributed.map((action) => {
          const enabled = action.isEnabled(selected);
          return (
            <Button
              key={action.id}
              size="small"
              disabled={!enabled}
              title={action.title?.(selected)}
              onClick={() => enabled && run(() => action.run(selected))}
            >
              {action.label}
            </Button>
          );
        })}
        <Button size="small" variant="danger" disabled={selected.length === 0} onClick={() => run(() => actions.remove(selected))}>
          Delete
        </Button>
      </div>
      {error || actionError ? <div className="qh-error" role="alert">{actionError ?? error}</div> : null}
      <div className="qh-split" ref={splitRef}>
        <div className="qh-table-scroll" style={{ flexBasis: `${100 - previewPercent}%` }} tabIndex={0} onKeyDown={onKeyDown} aria-label="Query history">
          {loaded && visible.length === 0 ? (
            <div className="qh-empty">
              {entries.length === 0 ? "No queries yet. The queries you run show here." : "No runs match the filters."}
            </div>
          ) : (
            <table className="qh-table" aria-multiselectable="true">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>File</th>
                  <th>Connection</th>
                  <th className="qh-num">Duration</th>
                  <th className="qh-num">Rows</th>
                  <th>Status</th>
                  <th aria-label="Plan" />
                  <th className="qh-col-sql">SQL</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((entry) => (
                  <tr
                    key={entry.id}
                    className={selectedIds.includes(entry.id) ? "qh-selected" : undefined}
                    aria-selected={selectedIds.includes(entry.id)}
                    onClick={(event) => select(entry, event)}
                    onDoubleClick={() => run(() => openDefault(entry))}
                  >
                    <td className="qh-nowrap" title={entry.startedAt}>{formatStartedAt(entry.startedAt, nowMs)}</td>
                    <td className="qh-nowrap" title={entry.fileUri ?? entry.fileName}>{entry.fileName}</td>
                    <td className="qh-nowrap">{[connectionLabel(entry), entry.database].filter(Boolean).join(" / ")}</td>
                    <td className="qh-num">{formatDuration(entry.durationMs)}</td>
                    <td className="qh-num qh-nowrap" title={resultSetLines(entry).join("\n") || undefined}>{rowsSummary(entry)}</td>
                    <td className={`qh-nowrap qh-status-${entry.status}`}>{statusLabel(entry)}</td>
                    <td className="qh-nowrap">{planCell(entry)}</td>
                    <td className="qh-col-sql qh-mono">{sqlSummary(entry.text)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div
          className="qh-divider"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the SQL preview"
          aria-valuemin={MIN_PREVIEW_PERCENT}
          aria-valuemax={MAX_PREVIEW_PERCENT}
          aria-valuenow={previewPercent}
          tabIndex={0}
          onMouseDown={(event) => {
            event.preventDefault();
            const split = splitRef.current;
            if (!split) {
              return;
            }
            const onMove = (move: globalThis.MouseEvent) => {
              const rect = split.getBoundingClientRect();
              if (rect.height > 0) {
                setQueryHistoryPreviewPercent(((rect.bottom - move.clientY) / rect.height) * 100);
              }
            };
            const onUp = () => {
              document.removeEventListener("mousemove", onMove);
              document.removeEventListener("mouseup", onUp);
            };
            document.addEventListener("mousemove", onMove);
            document.addEventListener("mouseup", onUp);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              setQueryHistoryPreviewPercent(previewPercent + (event.key === "ArrowUp" ? 5 : -5));
            }
          }}
        />
        {focused ? (
          <div className="qh-preview" style={{ flexBasis: `${previewPercent}%` }} aria-label="Selected query">
            <div className="qh-preview-header">
              {[focused.fileName, connectionLabel(focused), focused.database, INTENT_LABELS[focused.intent]].filter(Boolean).join(" · ")}
              {focused.textTruncated ? " · SQL cut short in the history" : ""}
            </div>
            {focused.error ? <div className="qh-preview-error">{focused.error}</div> : null}
            {(focused.resultSets?.length ?? 0) > 1 ? (
              <ul className="qh-preview-result-sets" aria-label="Result sets">
                {resultSetLines(focused).map((line) => <li key={line}>{line}</li>)}
              </ul>
            ) : null}
            <pre className="qh-preview-sql qh-mono">{focused.text}</pre>
          </div>
        ) : (
          // The same size with nothing selected, so the table doesn't move when a run is selected
          <div className="qh-preview qh-preview-empty" style={{ flexBasis: `${previewPercent}%` }}>Select a run to see its SQL.</div>
        )}
      </div>
    </div>
  );
}

function statusLabel(entry: QueryHistoryListEntry): string {
  switch (entry.status) {
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return INTENT_LABELS[entry.intent] || "Done";
  }
}

function planCell(entry: QueryHistoryListEntry) {
  if (entry.planCount === 0) {
    return null;
  }
  if (!entry.plansKept) {
    return <span className="qh-plan-gone" title="Plan no longer kept">Plan gone</span>;
  }
  return (
    <span className="qh-plan" title={entry.planCount === 1 ? "Has a query plan" : `Has ${entry.planCount} query plans`}>
      <span className="codicon codicon-type-hierarchy" aria-hidden="true" /> Plan
    </span>
  );
}
