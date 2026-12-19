import { useEffect, useState } from "react";
import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import { QueryPlanGraph } from "./QueryPlanGraph";
import "./output.css";

type PlanArtifact = QueryOutputArtifact & { graph: NonNullable<QueryOutputArtifact["graph"]> };

/**
 * A run's query plans: one plan alone, or a list of its statements to pick one from beside the chosen statement's plan.
 * The query output's plan view and a query history run's plans.
 */
export function QueryPlanStatements({
  plans,
  viewStateKey
}: {
  plans: readonly PlanArtifact[];
  /** Where the viewer keeps a plan's zoom and positions. */
  viewStateKey: (plan: PlanArtifact) => string;
}): JSX.Element | null {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = plans.find((plan) => plan.id === selectedId) ?? plans[0];

  useEffect(() => {
    if (plans.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !plans.some((plan) => plan.id === selectedId)) {
      setSelectedId(plans[0]!.id);
    }
  }, [plans, selectedId]);

  if (!selected) {
    return null;
  }

  if (plans.length === 1) {
    return (
      <QueryPlanGraph graph={selected.graph} viewStateKey={viewStateKey(selected)} />
    );
  }

  return (
    <div className="graph-plan-output">
      <div className="graph-plan-list" aria-label="Query plans">
        <span className="graph-plan-list-label">Plans</span>
        {plans.map((plan, index) => (
          <button
            key={plan.id}
            type="button"
            className={`graph-plan-list-item${plan.id === selected.id ? " is-selected" : ""}`}
            title={plan.title}
            onClick={() => setSelectedId(plan.id)}
          >
            {`Statement ${index + 1}`}
          </button>
        ))}
      </div>
      <div className="graph-plan-view">
        <QueryPlanGraph key={selected.id} graph={selected.graph} viewStateKey={viewStateKey(selected)} />
      </div>
    </div>
  );
}
