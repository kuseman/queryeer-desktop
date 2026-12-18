import { useEffect, useState } from "react";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { isPlanGraphArtifact, type PlanGraphArtifact } from "../../core.queryengine/query-plan/artifact-store";
import { getQueryPlanInteractionStore } from "../../core.queryengine/query-plan/interaction-store";
import { QueryPlanStatements } from "../../core.queryengine/query-plan/QueryPlanStatements";
import { runLabel } from "../api";
import type { QueryHistoryService } from "../service";
import type { HistoryPlanDocument } from "./plan-document";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; entry: QueryHistoryListEntry; plans: PlanGraphArtifact[] };

/** The plans of one run of the query history, a statement at a time, like the query output's plan view. */
export function HistoryPlanEditor({ document, service }: { document: HistoryPlanDocument; service: Pick<QueryHistoryService, "list" | "getPlans"> }) {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const entry = (await service.list()).find((candidate) => candidate.id === document.entryId);
        const plans = entry ? (await service.getPlans(entry.id) ?? []).filter(isPlanGraphArtifact) : [];
        if (!current) {
          return;
        }
        if (!entry) {
          setState({ status: "error", message: "This run is no longer in the query history." });
        } else if (plans.length === 0) {
          setState({ status: "error", message: "The plan of this run is no longer kept in the query history." });
        } else {
          // Graph ids of their own, so selecting in this tab doesn't select in a query's output showing the same plan
          setState({
            status: "ready",
            entry,
            plans: plans.map((plan, index) => ({ ...plan, graph: { ...plan.graph, id: `history-plan:${entry.id}:${index}` } }))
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
    return <div className="qh-plan-editor qh-plan-message">Reading the run from the query history…</div>;
  }
  if (state.status === "error") {
    return <div className="qh-plan-editor qh-plan-message" role="alert">{state.message}</div>;
  }
  return (
    <div className="qh-plan-editor">
      <header className="qh-plan-header">{runLabel(state.entry)}</header>
      <div className="qh-plan-body">
        <QueryPlanStatements
          plans={state.plans}
          viewStateKey={(plan) => `${plan.graph.id}:${plan.id}`}
          interactionStore={getQueryPlanInteractionStore()}
        />
      </div>
    </div>
  );
}
