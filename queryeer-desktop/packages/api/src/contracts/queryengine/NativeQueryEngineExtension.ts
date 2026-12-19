import type { EngineInvokeParams } from "../backend/Types.js";
import type { QueryExecuteOptions, QueryLargeValueReadResult } from "../backend/Types.js";
import type { CollectedResults } from "./QueryEngineTypes.js";
import type { Disposable } from "../editor/EditorApi.js";
import type { FileEntity } from "../files/FileEntity.js";
import type { GraphVertex } from "../graph/GraphDocument.js";
import type { QueryEditorHeaderItemContribution } from "./QueryEditorHeaderExtension.js";
import type { QueryEditorStatusItemContribution } from "./QueryEditorStatusExtension.js";

export type NativeQueryEngineContribution = {
  engineId: string;
  mimeTypes: readonly string[];
};

export type NativeQueryEngineInvokeOptions = {
  /** Don't ask the user to unlock a locked vault; reject instead, unless it can be unlocked without asking. */
  silent?: boolean;
};

export type NativeQueryExecutionContext = {
  engineId: string;
  text: string;
  fileId: string;
  engineState?: unknown;
  options?: QueryExecuteOptions;
  targetOutputSessionId?: string;
  interactiveSecurity?: boolean;
  /**
   * True for a run on the request's own engine and state (`execute` with `engineState`) rather than the file's: the
   * file only shows its output, so don't record the run's session or database on the file. Since 0.27.
   */
  standalone?: boolean;
};

export type NativeQueryExecutionContextProvider = (
  context: NativeQueryExecutionContext
) => { engineState?: unknown; options?: QueryExecuteOptions } | void;

export type NativeQueryEvent = {
  method: string;
  params: unknown;
};

export type NativeQueryEventListener = (
  event: NativeQueryEvent,
  context: NativeQueryExecutionContext
) => void;

export type NativeQueryExecuteRequest = {
  /** The query file to run. Its query editor runs it now if mounted, otherwise as soon as it shows the file. */
  fileId: string;
  /**
   * Text to run instead of the editor's content or selection. Pass it when the file was just
   * created, since the editor content may not be loaded yet when the run starts.
   */
  text?: string;
  /** The output to show the result in, e.g. `"core.queryengine.output.text"`; the user's choice when omitted. Since 0.27. */
  outputId?: string;
  /** The text output's format for this run, e.g. `"plain"`; the user's choice when omitted. Since 0.27. */
  format?: string;
  /**
   * The engine to run `text` on, with `engineState` (e.g. `{ connectionId, database }`), instead of the file's binding:
   * the file only lends its output panel, and its binding and text stay as they are. Pass both, and `text`. Since 0.27.
   */
  engineId?: string;
  engineState?: unknown;
};

/** An output of {@link NativeQueryEngineRegistry.getOutputs}. Since 0.27. */
export type NativeQueryOutputInfo = {
  /** The id to pass as `outputId`, e.g. `"core.queryengine.output.text"`. */
  id: string;
  title: string;
};

/** A query run without an editor, by {@link NativeQueryEngineRegistry.executeAndCollect}. Since 0.27. */
export type NativeQueryCollectRequest = {
  engineId: string;
  text: string;
  /**
   * What the engine needs to run it, e.g. its connection. The run's file id matches no file, so execution-context
   * providers that look up the file add nothing, and those that don't must not change it.
   */
  engineState?: unknown;
  options?: QueryExecuteOptions;
};

/**
 * Says which of an engine's files can show query plans. For those core shows the Estimated Plan and Actual Plan
 * toolbar actions and commands: Estimated Plan runs the query with the intent `plan.estimated`, and a run with Actual
 * Plan pressed with `plan.actual`, both asking for a `{ capability: "plan", kind: "graph" }` artifact, which core
 * shows in the Query Plan output. The backend engine produces the plan. Since 0.27.
 */
export type NativeQueryPlanSupport = {
  /** Whether the file, bound to this engine, can show its query plans now, e.g. by its connection's database. */
  supportsQueryPlan: (file: FileEntity) => boolean;
  /** Optional: calls `listener` when `supportsQueryPlan` may answer differently, so the toolbar updates. */
  subscribe?: (listener: () => void) => Disposable;
  /**
   * How to compare two of this engine's plans in Compare Query Plans: the same for all its plans, or by the run, e.g.
   * by its connection's dialect. Since 0.28
   */
  compare?: QueryPlanCompareSupport | ((run: QueryPlanCompareRun) => QueryPlanCompareSupport | undefined);
};

/** The run of a plan in Compare Query Plans, from the query history: its file may be closed by then. */
export type QueryPlanCompareRun = {
  engineId: string;
  connectionId?: string;
};

/**
 * Makes Compare Query Plans understand an engine's plans. Core compares any two plans without it: it matches operators
 * by their `label` and object (`object`, `table` or `index` properties), marks one whose `label` or `kind` changed, and
 * compares the metrics it knows. Since 0.28
 */
export type QueryPlanCompareSupport = {
  /** Metrics to compare, besides core's; one with the `propertyId` of a core metric replaces it. */
  metrics?: QueryPlanCompareMetric[];
  /**
   * A key that is the same for the same operator in two plans of this engine, e.g. operator and index; `undefined`
   * when the vertex has none. Never the vertex id, which is stable only within one plan.
   */
  matchKey?: (vertex: GraphVertex) => string | undefined;
};

/** A number that Compare Query Plans shows with its change, on a vertex or in the plan's document properties. */
export type QueryPlanCompareMetric = {
  /** The property's id, in a vertex's or the document's property groups. */
  propertyId: string;
  /** Which change is better: shown green, the other red; `neutral` changes are not coloured. */
  direction: "lowerIsBetter" | "higherIsBetter" | "neutral";
  /** A change smaller than this gets no badge on the vertex (the property table shows every change). */
  absoluteMinimum?: number;
};

export type NativeQueryEngineRegistry = {
  registerEngine: (contribution: NativeQueryEngineContribution) => Disposable;
  /**
   * Calls the backend engine's `QueryEngineProvider.invoke(fileId, action, payload)` and resolves to what it returns
   * (`undefined` for `null`). Rejects if the provider throws (with its message) or the backend isn't running.
   */
  invoke: <TResult = unknown>(
    params: EngineInvokeParams,
    options?: NativeQueryEngineInvokeOptions
  ) => Promise<TResult>;
  registerExecutionContextProvider: (
    engineId: string,
    provider: NativeQueryExecutionContextProvider
  ) => Disposable;
  onQueryEvent: (engineId: string, listener: NativeQueryEventListener) => Disposable;
  /**
   * Turns on core's query plan actions for files bound to `engineId` that `support` accepts; see
   * {@link NativeQueryPlanSupport}. A file is supported when any registration for its engine accepts it. Since 0.27.
   */
  registerQueryPlanSupport: (engineId: string, support: NativeQueryPlanSupport) => Disposable;
  registerEditorHeaderItem: (contribution: QueryEditorHeaderItemContribution) => Disposable;
  registerEditorStatusItem: (contribution: QueryEditorStatusItemContribution) => Disposable;
  /**
   * Requests a run of a query file, like the Execute Query command but aimed at `fileId`
   * instead of the active editor. Only one request is pending at a time; a later request
   * (from any source) replaces one whose editor has not picked it up yet.
   */
  execute: (request: NativeQueryExecuteRequest) => void;
  /**
   * Runs a query without an editor and resolves to all its result sets, e.g. to copy a result or open it in a new
   * tab. Keeps every row in memory, so for small results. Asks the user to unlock a locked vault. Rejects when the
   * query fails, with the backend's message, or when the backend isn't running. Query-event listeners see the run,
   * under a file id that matches no file. Since 0.27.
   */
  executeAndCollect: (request: NativeQueryCollectRequest) => Promise<CollectedResults>;
  /**
   * The outputs a user can pick to show a query's rows in, as in the toolbar's output picker, e.g. for an
   * `outputId` setting to pass to {@link execute}. Since 0.27.
   */
  getOutputs: () => NativeQueryOutputInfo[];
  /**
   * The full value of a cell larger than the backend's inline limit (16 KB by default): such a cell reaches the grid
   * as a `QueryLargeValueCell`, with a `preview` and a `ref`, and this reads it by its `ref`, as the value preview
   * does. A value is kept until its query file runs again, closes, or the backend restarts; after that this rejects,
   * so read it when the user acts on the cell. Since 0.25.
   */
  readLargeValue: (ref: string) => Promise<QueryLargeValueReadResult>;
};
