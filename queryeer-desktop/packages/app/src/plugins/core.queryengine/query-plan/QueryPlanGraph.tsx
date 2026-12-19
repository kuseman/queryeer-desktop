import type { ReactNode } from "react";
import type { GraphDocument, GraphEntity } from "@queryeer/api/graph";
import { GraphViewer } from "../../core.graph/GraphViewer";
import { resolveQueryPlanOperatorIcon } from "./icons";
import { getQueryPlanInteractionStore } from "./interaction-store";
import "./output.css";

/**
 * One query plan's graph, with the operators' icons, its selection kept in the query plans' interaction store. The query
 * output's plan view, a history run's plans and Compare Query Plans. The assistant's plan tools see only the active
 * query file's latest plan, the output's, not a plan in a history or compare tab.
 */
export function QueryPlanGraph({
  graph,
  viewStateKey,
  initialPropertiesPanelCollapsed,
  onSelectionChanged
}: {
  graph: GraphDocument;
  /** Where the viewer keeps the plan's zoom and positions. */
  viewStateKey: string;
  initialPropertiesPanelCollapsed?: boolean;
  onSelectionChanged?: (entity: GraphEntity | null) => void;
}): JSX.Element {
  return (
    <GraphViewer
      graph={graph}
      viewStateKey={viewStateKey}
      iconResolver={resolveQueryPlanOperatorIcon}
      interactionStore={getQueryPlanInteractionStore()}
      initialPropertiesPanelCollapsed={initialPropertiesPanelCollapsed}
      onSelectionChanged={onSelectionChanged}
    />
  );
}

/** A line in place of a plan, centred: while it is read, or why there is none (`alert`). */
export function QueryPlanMessage({ children, alert = false }: { children: ReactNode; alert?: boolean }): JSX.Element {
  return (
    <div className="query-plan-message" role={alert ? "alert" : undefined}>
      {children}
    </div>
  );
}
