import { useEffect, useState } from "react";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import type { PlanGraphArtifact } from "../../core.queryengine/query-plan/artifact-store";
import { QueryPlanMessage } from "../../core.queryengine/query-plan/QueryPlanGraph";
import { QueryPlanStatements } from "../../core.queryengine/query-plan/QueryPlanStatements";
import { runLabel } from "../api";
import type { QueryHistoryService } from "../service";
import type { HistoryPlanDocument } from "./plan-document";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entry: QueryHistoryListEntry; plans: PlanGraphArtifact[] };

/** The plans of one run of the query history, a statement at a time, like the query output's plan view. */
export function HistoryPlanEditor({ document, service }: { document: HistoryPlanDocument; service: Pick<QueryHistoryService, "getRun"> }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const run = await service.getRun(document.entryId);
        if (!current) {
          return;
        }
        if (!run) {
          setState({ status: "error", message: "This run is no longer in the query history." });
        } else if (run.plans.length === 0) {
          setState({ status: "error", message: "The plan of this run is no longer kept in the query history." });
        } else {
          // Graph ids of their own, so selecting in this tab doesn't select in a query's output showing the same plan
          setState({
            status: "ready",
            entry: run.entry,
            plans: run.plans.map((plan, index) => ({ ...plan, graph: { ...plan.graph, id: `history-plan:${run.entry.id}:${index}` } }))
          });
        }
      } catch (error) {
        if (current) {
          setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [document.entryId, service]);

  if (state.status === "loading") {
    return <QueryPlanMessage>Reading the run from the query history…</QueryPlanMessage>;
  }
  if (state.status === "error") {
    return <QueryPlanMessage alert>{state.message}</QueryPlanMessage>;
  }
  return (
    <div className="qh-plan-editor">
      <header className="qh-plan-header">{runLabel(state.entry)}</header>
      <div className="qh-plan-body">
        <QueryPlanStatements
          plans={state.plans}
          viewStateKey={(plan) => `${plan.graph.id}:${plan.id}`}
        />
      </div>
    </div>
  );
}
