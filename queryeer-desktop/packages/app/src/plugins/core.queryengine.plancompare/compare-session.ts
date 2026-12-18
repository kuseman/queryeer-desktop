import type { GraphDocument, GraphVertex } from "@queryeer/api/graph";
import type { QueryPlanCompareSupport } from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { isPlanGraphArtifact, type PlanGraphArtifact } from "../core.queryengine/query-plan/artifact-store";
import { getQueryPlanInteractionStore } from "../core.queryengine/query-plan/interaction-store";
import { decorateComparedPlan, type CompareSide } from "./plan-decorate";
import { compareMetrics, diffPlans, diffTotals, planTotals, plansDiffer, type MetricDelta, type VertexDiff } from "./plan-diff";
import { matchPlans, planTree, type PlanMatch } from "./plan-match";
import { compareWarnings, initialStatements, pickStatement, type CompareWarning } from "./plan-runs";
import type { QueryHistoryApi } from "../core.queryengine.history/api";
import { planCompareTitle, type PlanCompareDocument } from "./compare-document";

export type PlanCompareSelection = { side: CompareSide; vertexId: string };

/** Two plans compared: what the editor and its sidebar show. */
export type PlanComparison = {
  graphA: GraphDocument;
  graphB: GraphDocument;
  match: PlanMatch;
  diffsA: Map<string, VertexDiff>;
  diffsB: Map<string, VertexDiff>;
  totals: MetricDelta[];
  verticesA: Map<string, GraphVertex>;
  verticesB: Map<string, GraphVertex>;
};

export type PlanCompareState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | ({ status: "ready" } & ComparedRuns & {
    statementA: number;
    statementB: number;
    warnings: CompareWarning[];
    selection: PlanCompareSelection | null;
  });

/** The two runs and their plans, one for each statement. */
type ComparedRuns = {
  a: QueryHistoryListEntry;
  b: QueryHistoryListEntry;
  plansA: PlanGraphArtifact[];
  plansB: PlanGraphArtifact[];
};

export type PlanCompareSessionDeps = {
  service: Pick<QueryHistoryApi, "list" | "getPlans">;
  compareSupport: (run: { engineId: string; connectionId?: string }) => QueryPlanCompareSupport | undefined;
  /** Keeps the tab's reference, e.g. a new statement, with the tab. */
  persist: (document: PlanCompareDocument) => void;
};

/** One compare tab: loads its two runs from the history and compares the chosen statements. */
export class PlanCompareSession {
  private state: PlanCompareState = { status: "loading" };
  private readonly comparisons = new Map<string, PlanComparison>();
  private readonly listeners = new Set<() => void>();
  private loading: Promise<void> | null = null;

  public constructor(
    public readonly fileId: string,
    private document: PlanCompareDocument,
    private readonly deps: PlanCompareSessionDeps
  ) {}

  public getState = (): PlanCompareState => this.state;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public load(): Promise<void> {
    this.loading ??= this.read().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** Swaps the runs: B becomes the run compared against, A the one compared. Kept with the tab. */
  public swap(): void {
    const state = this.state;
    if (state.status !== "ready") {
      return;
    }
    const runs: ComparedRuns = { a: state.b, b: state.a, plansA: state.plansB, plansB: state.plansA };
    const statements = { statementA: state.statementB, statementB: state.statementA };
    this.document = {
      ...this.document,
      entryA: state.b.id,
      entryB: state.a.id,
      ...statements,
      title: planCompareTitle(state.b, state.a)
    };
    this.deps.persist(this.document);
    this.comparisons.clear();
    this.setState({
      ...state,
      ...runs,
      ...statements,
      warnings: compareWarnings(runs.a, runs.b),
      selection: this.selectRoot(runs, statements.statementA, statements.statementB)
    });
  }

  public pickStatement(side: CompareSide, index: number): void {
    if (this.state.status !== "ready") {
      return;
    }
    const next = pickStatement(
      { statementA: this.state.statementA, statementB: this.state.statementB },
      side,
      index,
      this.state.plansA.length,
      this.state.plansB.length
    );
    this.document = { ...this.document, ...next };
    this.deps.persist(this.document);
    this.setState({ ...this.state, ...next, selection: this.selectRoot(this.state, next.statementA, next.statementB) });
  }

  /** Selects a vertex of one side; the view selects its match on the other side. */
  public select(selection: PlanCompareSelection | null): void {
    if (this.state.status !== "ready") {
      return;
    }
    const current = this.state.selection;
    if (current?.side === selection?.side && current?.vertexId === selection?.vertexId) {
      return;
    }
    this.setState({ ...this.state, selection });
  }

  /**
   * What one side's viewer reports as selected. The view selects the match of a selection on the other side, and that
   * side then reports it back: such an echo is not a new selection, and neither is the other side going empty because
   * the selection has no match there.
   */
  public reportSelection(side: CompareSide, vertexId: string | null): void {
    const state = this.state;
    if (state.status !== "ready") {
      return;
    }
    const current = state.selection;
    if (current && current.side !== side) {
      const match = this.matchOf(current);
      if (vertexId === match || (vertexId === null && match === undefined)) {
        return;
      }
    }
    if (vertexId === null && current && current.side !== side) {
      // The match was deselected in the other plan: deselect the pair
      this.select(null);
      return;
    }
    this.select(vertexId === null ? null : { side, vertexId });
  }

  /** The vertex of the other side that a selection's vertex matched, if any. */
  public matchOf(selection: PlanCompareSelection): string | undefined {
    const comparison = this.getComparison();
    if (!comparison) {
      return undefined;
    }
    return selection.side === "A" ? comparison.match.aToB.get(selection.vertexId) : comparison.match.bToA.get(selection.vertexId);
  }

  /** The comparison of the chosen statements, computed once for each pair. */
  public getComparison(): PlanComparison | undefined {
    const state = this.state;
    if (state.status !== "ready") {
      return undefined;
    }
    return this.compare(state, state.statementA, state.statementB);
  }

  /** The id of a side's graph: selections are kept per side and statement. */
  public graphId(side: CompareSide, statement: number): string {
    return `plan-compare:${this.fileId}:${side}:${statement}`;
  }

  private compare(state: ComparedRuns, statementA: number, statementB: number): PlanComparison | undefined {
    const planA = state.plansA[statementA];
    const planB = state.plansB[statementB];
    if (!planA || !planB) {
      return undefined;
    }
    const key = `${statementA}:${statementB}`;
    const cached = this.comparisons.get(key);
    if (cached) {
      return cached;
    }
    const support = this.deps.compareSupport({ engineId: state.a.engineId, ...(state.a.connectionId ? { connectionId: state.a.connectionId } : {}) })
      ?? this.deps.compareSupport({ engineId: state.b.engineId, ...(state.b.connectionId ? { connectionId: state.b.connectionId } : {}) });
    const metrics = compareMetrics(support);
    const match = matchPlans(planA.graph, planB.graph, support?.matchKey);
    const { byA, byB } = diffPlans(planA.graph, planB.graph, match, metrics);
    const verticesA = new Map(planA.graph.vertices.map((vertex) => [vertex.id, vertex]));
    const verticesB = new Map(planB.graph.vertices.map((vertex) => [vertex.id, vertex]));
    const value: PlanComparison = {
      graphA: decorateComparedPlan(planA.graph, "A", this.graphId("A", statementA), byA, verticesB),
      graphB: decorateComparedPlan(planB.graph, "B", this.graphId("B", statementB), byB, verticesA),
      match,
      diffsA: byA,
      diffsB: byB,
      totals: diffTotals(planTotals(planA.graph, runTotals(state.a, state.plansA.length)), planTotals(planB.graph, runTotals(state.b, state.plansB.length)), metrics),
      verticesA,
      verticesB
    };
    this.comparisons.set(key, value);
    return value;
  }

  /**
   * A statement opens with the root of A selected, and its match in B. Put in the viewers' interaction store before they
   * show the statement, so they start with it selected and report what the session already has.
   */
  private selectRoot(runs: ComparedRuns, statementA: number, statementB: number): PlanCompareSelection | null {
    const plan = runs.plansA[statementA];
    const root = plan ? planTree(plan.graph).roots[0] : undefined;
    const comparison = this.compare(runs, statementA, statementB);
    if (root === undefined || !comparison) {
      return null;
    }
    const store = getQueryPlanInteractionStore();
    const show = (graphId: string, vertexId: string | undefined) => {
      if (vertexId === undefined) {
        store.clearSelection(graphId);
      } else {
        store.select(graphId, { type: "vertex", entityId: vertexId });
      }
    };
    show(this.graphId("A", statementA), root);
    show(this.graphId("B", statementB), comparison.match.aToB.get(root));
    return { side: "A", vertexId: root };
  }

  /**
   * Where a new tab opens: the first statement whose plans differ, when both runs have as many statements (the same
   * script run twice); otherwise, or when none differ, the first.
   */
  private firstChangedStatement(runs: ComparedRuns): { statementA: number; statementB: number } {
    if (runs.plansA.length === runs.plansB.length) {
      for (let index = 0; index < runs.plansA.length; index++) {
        const comparison = this.compare(runs, index, index);
        if (comparison && plansDiffer([...comparison.diffsA.values(), ...comparison.diffsB.values()], comparison.totals)) {
          return { statementA: index, statementB: index };
        }
      }
    }
    return { statementA: 0, statementB: 0 };
  }

  private async read(): Promise<void> {
    try {
      const entries = await this.deps.service.list();
      const a = entries.find((entry) => entry.id === this.document.entryA);
      const b = entries.find((entry) => entry.id === this.document.entryB);
      if (!a || !b) {
        this.setState({ status: "error", message: "A run of this comparison is no longer in the query history." });
        return;
      }
      const [plansA, plansB] = await Promise.all([this.deps.service.getPlans(a.id), this.deps.service.getPlans(b.id)]);
      const graphsA = (plansA ?? []).filter(isPlanGraphArtifact);
      const graphsB = (plansB ?? []).filter(isPlanGraphArtifact);
      if (graphsA.length === 0 || graphsB.length === 0) {
        this.setState({ status: "error", message: "The plan of a run of this comparison is no longer kept in the query history." });
        return;
      }
      this.comparisons.clear();
      const runs = { a, b, plansA: graphsA, plansB: graphsB };
      const chosen = this.document.statementA !== undefined || this.document.statementB !== undefined;
      const statements = initialStatements(graphsA.length, graphsB.length, chosen ? this.document : this.firstChangedStatement(runs));
      const title = planCompareTitle(a, b);
      if (title !== this.document.title || !chosen) {
        // Kept with the tab, so it opens on the same statements again
        this.document = { ...this.document, ...statements, title };
        this.deps.persist(this.document);
      }
      this.setState({ status: "ready", a, b, plansA: graphsA, plansB: graphsB, ...statements, warnings: compareWarnings(a, b), selection: this.selectRoot(runs, statements.statementA, statements.statementB) });
    } catch (error) {
      this.setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  private setState(next: PlanCompareState): void {
    this.state = next;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

/** A run's duration and rows count for its plan's totals only when the run had that one plan. */
function runTotals(entry: QueryHistoryListEntry, planCount: number): { durationMs?: number; rowCount?: number } {
  if (planCount !== 1) {
    return {};
  }
  return {
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.rowCount !== undefined ? { rowCount: entry.rowCount } : {})
  };
}

const sessions = new Map<string, PlanCompareSession>();
const sessionListeners = new Set<() => void>();

/** The tab's session, made on first use. */
export function planCompareSessionFor(fileId: string, document: PlanCompareDocument, deps: PlanCompareSessionDeps): PlanCompareSession {
  let session = sessions.get(fileId);
  if (!session) {
    session = new PlanCompareSession(fileId, document, deps);
    sessions.set(fileId, session);
    // Made while the editor renders: the sidebar hears of it after that render
    queueMicrotask(notifySessionListeners);
  }
  return session;
}

export function findPlanCompareSession(fileId: string | null | undefined): PlanCompareSession | undefined {
  return fileId ? sessions.get(fileId) : undefined;
}

export function subscribePlanCompareSessions(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function disposePlanCompareSession(fileId: string): void {
  if (sessions.delete(fileId)) {
    notifySessionListeners();
  }
}

function notifySessionListeners(): void {
  for (const listener of [...sessionListeners]) {
    listener();
  }
}
