import { useEffect, useState, useSyncExternalStore } from "react";
import type { GraphPropertyValue } from "@queryeer/api/graph";
import { formatChange } from "./plan-decorate";
import { pairPropertyRows } from "./compare-properties";
import { findPlanCompareSession, subscribePlanCompareSessions, type PlanCompareSession } from "./compare-session";
import { usePlanCompareState } from "./PlanCompareEditor";
import { Select } from "../../renderer/components/Controls";

/** The active compare tab's statements, warnings and the selected operators' properties, side by side. */
export function PlanCompareSidebar({
  getActiveFileId,
  onActiveFileChanged
}: {
  getActiveFileId: () => string | null;
  onActiveFileChanged: (listener: (fileId: string | null) => void) => () => void;
}) {
  const [activeFileId, setActiveFileId] = useState(getActiveFileId);
  useEffect(() => onActiveFileChanged(setActiveFileId), [onActiveFileChanged]);
  const session = useSyncExternalStore(subscribePlanCompareSessions, () => findPlanCompareSession(activeFileId));
  return session ? <SessionSidebar session={session} /> : <div className="pc-sidebar pc-muted">No comparison is active.</div>;
}

function SessionSidebar({ session }: { session: PlanCompareSession }) {
  const state = usePlanCompareState(session);
  if (state?.status !== "ready") {
    return <div className="pc-sidebar pc-muted">{state?.status === "error" ? state.message : "Loading…"}</div>;
  }
  const comparison = session.getComparison();
  const selection = state.selection;
  const idA = selection ? (selection.side === "A" ? selection.vertexId : comparison?.match.bToA.get(selection.vertexId)) : undefined;
  const idB = selection ? (selection.side === "B" ? selection.vertexId : comparison?.match.aToB.get(selection.vertexId)) : undefined;
  const vertexA = idA ? comparison?.verticesA.get(idA) : undefined;
  const vertexB = idB ? comparison?.verticesB.get(idB) : undefined;
  const rows = pairPropertyRows(vertexA, vertexB);

  return (
    <div className="pc-sidebar">
      {state.plansA.length > 1 || state.plansB.length > 1 ? (
        <div className="pc-statements">
          {(["A", "B"] as const).map((side) => {
            const count = side === "A" ? state.plansA.length : state.plansB.length;
            const value = side === "A" ? state.statementA : state.statementB;
            return (
              <label key={side} className="pc-field">
                <span>Statement of {side}</span>
                <Select size="small" value={value} onChange={(event) => session.pickStatement(side, Number(event.target.value))}>
                  {Array.from({ length: count }, (_, index) => <option key={index} value={index}>Statement {index + 1}</option>)}
                </Select>
              </label>
            );
          })}
        </div>
      ) : null}
      {state.warnings.length > 0 ? (
        <ul className="pc-sidebar-warnings">
          {state.warnings.map((warning) => <li key={warning.id}>{warning.message}</li>)}
        </ul>
      ) : null}
      {!selection ? (
        <div className="pc-muted">Select an operator in either plan to compare its properties.</div>
      ) : (
        <>
          <div className="pc-pair-title">
            <span>{vertexA?.label ?? "Only in B"}</span>
            <span className="pc-muted"> ↔ </span>
            <span>{vertexB?.label ?? "Only in A"}</span>
          </div>
          <table className="pc-properties">
            <thead>
              <tr>
                <th>Property</th>
                <th>A</th>
                <th>B</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <PropertyRowView key={row.key} row={row} showGroup={index === 0 || rows[index - 1]?.group !== row.group} />
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function PropertyRowView({ row, showGroup }: { row: ReturnType<typeof pairPropertyRows>[number]; showGroup: boolean }) {
  return (
    <>
      {showGroup ? (
        <tr className="pc-group-row">
          <th colSpan={4}>{row.group}</th>
        </tr>
      ) : null}
      <tr className={row.changed ? "pc-changed" : undefined}>
        <td>{row.label}</td>
        <td className="pc-value">{display(row.a, row.unit)}</td>
        <td className="pc-value">{display(row.b, row.unit)}</td>
        <td className="pc-num">{formatChange(row.change)}</td>
      </tr>
    </>
  );
}

function display(value: GraphPropertyValue | undefined, unit?: string): string {
  if (value === undefined) {
    return "—";
  }
  if (value === null) {
    return "";
  }
  const text = typeof value === "number" ? value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(value);
  return unit && typeof value === "number" ? `${text} ${unit}` : text;
}
