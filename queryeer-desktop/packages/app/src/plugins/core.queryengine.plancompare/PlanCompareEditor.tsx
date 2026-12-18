import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { GraphEntity } from "@queryeer/api/graph";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { GraphViewer } from "../core.graph/GraphViewer";
import { resolveQueryPlanOperatorIcon } from "../core.queryengine/query-plan/icons";
import { getQueryPlanInteractionStore } from "../core.queryengine/query-plan/interaction-store";
import { formatChange, formatValue, type CompareSide } from "./plan-decorate";
import type { MetricDelta } from "./plan-diff";
import { runLabel } from "../core.queryengine.history/api";
import { Button } from "../../renderer/components/Controls";
import type { PlanCompareSession, PlanCompareState } from "./compare-session";

export function usePlanCompareState(session: PlanCompareSession | undefined): PlanCompareState | undefined {
  return useSyncExternalStore(
    (listener) => session?.subscribe(listener) ?? (() => undefined),
    () => session?.getState()
  );
}

/** Two runs' plans side by side, with their totals above. */
export function PlanCompareEditor({ session }: { session: PlanCompareSession }) {
  const state = usePlanCompareState(session);
  useEffect(() => {
    void session.load();
  }, [session]);

  const comparison = state?.status === "ready" ? session.getComparison() : undefined;

  // Linked selection: the match of what is selected on one side is selected on the other; no selection, none on either
  const selection = state?.status === "ready" ? state.selection : null;
  const graphIdA = state?.status === "ready" ? session.graphId("A", state.statementA) : undefined;
  const graphIdB = state?.status === "ready" ? session.graphId("B", state.statementB) : undefined;
  // A layout effect, so the viewers, whose effects run after it, report what is selected now and not what was before
  useLayoutEffect(() => {
    if (!graphIdA || !graphIdB || !comparison) {
      return;
    }
    const store = getQueryPlanInteractionStore();
    const show = (graphId: string, vertexId: string | undefined) => {
      if ((store.get(graphId).selection?.entityId ?? undefined) === vertexId) {
        return;
      }
      if (vertexId === undefined) {
        store.clearSelection(graphId);
      } else {
        store.select(graphId, { type: "vertex", entityId: vertexId });
      }
    };
    // Its own side too: the session selects as well, e.g. the root when a plan opens
    const ownId = selection?.vertexId;
    const matched = selection ? session.matchOf(selection) : undefined;
    show(selection?.side === "B" ? graphIdB : graphIdA, ownId);
    show(selection?.side === "B" ? graphIdA : graphIdB, matched);
  }, [selection, graphIdA, graphIdB, comparison, session]);

  // Stable, so the viewers report a selection only when it changes
  const onSelection = useMemo(() => {
    const report = (side: CompareSide) => (entity: GraphEntity | null) => {
      session.reportSelection(side, entity?.type === "vertex" ? entity.entity.id : null);
    };
    return { A: report("A"), B: report("B") };
  }, [session]);

  if (!state || state.status === "loading") {
    return <div className="pc-editor pc-message">Reading the runs from the query history…</div>;
  }
  if (state.status === "error") {
    return <div className="pc-editor pc-message" role="alert">{state.message}</div>;
  }
  if (!comparison) {
    return <div className="pc-editor pc-message">Pick a statement on each side.</div>;
  }

  return (
    <div className="pc-editor">
      <TotalsStrip a={state.a} b={state.b} totals={comparison.totals} onSwap={() => session.swap()} />
      {state.warnings.length > 0 ? (
        <div className="pc-warnings" role="status">
          {state.warnings.map((warning) => <span key={warning.id}>{warning.message}</span>)}
        </div>
      ) : null}
      <div className="pc-sides">
        {(["A", "B"] as const).map((side) => {
          const entry = side === "A" ? state.a : state.b;
          const graph = side === "A" ? comparison.graphA : comparison.graphB;
          const statement = side === "A" ? state.statementA : state.statementB;
          const count = side === "A" ? state.plansA.length : state.plansB.length;
          return (
            <section key={side} className="pc-side" aria-label={`Plan ${side}`}>
              <header className="pc-side-header">
                <span className="pc-side-badge">{side}</span>
                <span>{runLabel(entry)}</span>
                {count > 1 ? <span className="pc-muted">Statement {statement + 1} of {count}</span> : null}
              </header>
              <div className="pc-graph">
                <GraphViewer
                  key={graph.id}
                  graph={graph}
                  viewStateKey={graph.id}
                  iconResolver={resolveQueryPlanOperatorIcon}
                  interactionStore={getQueryPlanInteractionStore()}
                  initialPropertiesPanelCollapsed
                  onSelectionChanged={onSelection[side]}
                />
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function TotalsStrip({ a, b, totals, onSwap }: { a: QueryHistoryListEntry; b: QueryHistoryListEntry; totals: MetricDelta[]; onSwap: () => void }) {
  return (
    <div className="pc-totals" aria-label="Totals">
      <table>
        <thead>
          <tr>
            <th>
              <Button
                size="small"
                variant="ghost"
                icon={<span className="codicon codicon-arrow-swap" />}
                title="Swap A and B: compare the other way round"
                aria-label="Swap A and B"
                onClick={onSwap}
              />
            </th>
            <th title={runLabel(a)}>A</th>
            <th title={runLabel(b)}>B</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {totals.map((total) => (
            <tr key={total.propertyId}>
              <th scope="row">{total.label}</th>
              <td className="pc-num">{formatValue(total.a, total.unit)}</td>
              <td className="pc-num">{formatValue(total.b, total.unit)}</td>
              <td className={`pc-num pc-verdict-${total.verdict}`}>{formatChange(total.change)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
