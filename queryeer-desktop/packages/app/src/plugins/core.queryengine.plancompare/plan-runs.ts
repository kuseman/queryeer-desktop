import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { isRunOfFile, type QueryFileRef } from "../core.queryengine.history/api";

export type StatementPair = { statementA: number; statementB: number };

/** Clamps the statements to the plans there are; statement 0 when none is asked for. */
export function initialStatements(countA: number, countB: number, requested?: Partial<StatementPair>): StatementPair {
  const clamp = (index: number | undefined, count: number) => Math.min(Math.max(0, index ?? 0), Math.max(0, count - 1));
  return { statementA: clamp(requested?.statementA, countA), statementB: clamp(requested?.statementB, countB) };
}

/**
 * Picks a statement on one side. When both runs have as many statements, the other side follows by index: the same
 * script run twice.
 */
export function pickStatement(current: StatementPair, side: "A" | "B", index: number, countA: number, countB: number): StatementPair {
  if (countA === countB) {
    return initialStatements(countA, countB, { statementA: index, statementB: index });
  }
  return initialStatements(countA, countB, side === "A" ? { ...current, statementA: index } : { ...current, statementB: index });
}

/**
 * The run to compare `current` with in "Compare with Previous Plan": the latest earlier run of the same file that still
 * has its plans, with the same intent if there is one, else with any intent.
 */
export function findPreviousPlanRun(entries: readonly QueryHistoryListEntry[], current: QueryHistoryListEntry): QueryHistoryListEntry | undefined {
  const earlier = entries
    .filter((entry) => entry.id !== current.id && isRunOfFile(entry, current) && entry.plansKept && entry.startedAt <= current.startedAt)
    .sort((x, y) => (x.startedAt < y.startedAt ? 1 : x.startedAt > y.startedAt ? -1 : 0));
  return earlier.find((entry) => entry.intent === current.intent) ?? earlier[0];
}

/** The latest run of the file that still has its plans: the one the plan output shows. */
export function latestPlanRun(entries: readonly QueryHistoryListEntry[], file: QueryFileRef): QueryHistoryListEntry | undefined {
  return entries
    .filter((entry) => isRunOfFile(entry, file) && entry.plansKept)
    .reduce<QueryHistoryListEntry | undefined>((latest, entry) => (!latest || entry.startedAt > latest.startedAt ? entry : latest), undefined);
}

export type CompareWarning = { id: string; message: string };

/** Why two runs may not compare as they are; shown, not blocking. */
export function compareWarnings(a: QueryHistoryListEntry, b: QueryHistoryListEntry): CompareWarning[] {
  const warnings: CompareWarning[] = [];
  const connection = (entry: QueryHistoryListEntry) => entry.connectionId ?? entry.connectionName;
  if (connection(a) !== connection(b)) {
    warnings.push({ id: "connection", message: "The runs used different connections." });
  } else if ((a.database ?? "") !== (b.database ?? "")) {
    warnings.push({ id: "database", message: `The runs used different databases (${a.database ?? "?"} and ${b.database ?? "?"}).` });
  }
  const estimated = (entry: QueryHistoryListEntry) => entry.intent === "plan.estimated";
  if (estimated(a) !== estimated(b)) {
    warnings.push({ id: "intent", message: "One plan is estimated and the other actual: actual numbers show only on one side." });
  }
  if (a.engineId !== b.engineId) {
    warnings.push({ id: "engine", message: "The runs used different query engines." });
  }
  return warnings;
}
