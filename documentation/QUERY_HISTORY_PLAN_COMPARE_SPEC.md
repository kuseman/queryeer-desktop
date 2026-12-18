# Query History and Plan Compare Spec

**Status:** designed 2026-12-18 on branch `compare_query_plans`; not built. Core ships first; the SQL Server dialect (queryeer-desktop-plugins `plugins/sqlserver`) fills in richer data in a release of its own.

## Why

"Why is this query with `FORCESEEK` faster?" needs two plans side by side and the numbers that say how much. Today Queryeer shows one plan per run and forgets it on the next run (`query-plan/artifact-store.ts` keeps the latest per file, in memory). Comparing needs earlier runs to still exist, which is a query history; history is useful on its own, and plan compare is a view over two of its entries.

## Goals and non-goals

Goals:
- A persistent history of every editor run, with its plans when it had any.
- Compare two runs' plans side by side, with linked selection and per-operator deltas, and a strip of statement totals.
- Generic across engines: any engine that sends `plan` graph artifacts gets compare; a dialect can make it smarter.
- A core-only first release; the SQL Server plugin adds statement totals and matching hints later, through API in that release.

Not in v1:
- Running A and B from a compare command (warm/cold cache, N repeats, cancel).
- History for plugins (`context.queryHistory`); waits for a second user, e.g. assistant tools.
- Saving a comparison as a shareable file.
- A "recent runs of this file" sidebar view.
- Recording standalone runs (`executeAndCollect`, tree actions, assistant-run queries).

## Query History

### What is recorded

Every editor run: Execute, Execute selection, Estimated Plan, a run with Actual Plan on. The recorder listens with `QueryEngineService.onQueryEvent` and skips runs whose execution params are `standalone`.

```ts
type QueryHistoryEntry = {
  id: string;                  // uuid
  queryExecutionId: string;
  workspaceId?: string;
  fileId: string;
  fileUri?: string;            // absent for an unsaved file
  fileName: string;
  engineId: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  text: string;                // what ran: the selection when a selection ran
  intent: "query" | "plan.estimated" | "plan.actual";
  startedAt: string;           // ISO
  durationMs?: number;         // QueryCompletedNotification.metrics
  rowCount?: number;
  status: "completed" | "failed" | "cancelled";
  error?: string;
  planCount: number;           // 0 = no plans; plans are stored apart
};
```

No connection secrets are stored. The SQL text is stored as it ran.

### Storage

`QueryHistoryStore` in Electron main, like `recent-files-store.ts` (IPC handlers, write-then-rename):

- `userData/query-history/entries.jsonl`: one entry per line, appended; rewritten when trimmed.
- `userData/query-history/plans/<entryId>.json`: the entry's `PlanGraphArtifact[]`.
- Per user, across workspaces; entries carry `workspaceId` and `fileUri` for filtering.
- Limits: the last N entries (default 1000); plans for the last M entries that have plans (default 100). An entry whose plans were trimmed keeps `planCount` but shows "Plan no longer kept".
- Commands: Clear Query History. Setting: `queryHistory.enabled` (default on).

### The history editor

A virtual file of MIME type `application/x-queryeer-query-history`, like Observability: one tab, opened by the "Query History" command (palette) and from the plan output.

- Editor: a full-width table, newest first: time, file, connection/database, duration, rows, status, plan icon, the start of the SQL. A SQL preview of the selected row.
- Row actions: Open in New Tab, Insert at Cursor, Copy SQL, Show Plan, Delete.
- Two rows selected, both with plans: Compare.
- A sidebar view, only while the history tab is active (`when: activeFile?.mimeType == 'application/x-queryeer-query-history'`): This file / All, connection, status, has plan, text search, date range.

## Plan Compare

### The compare file

A virtual file of MIME type `application/x-queryeer-plan-compare` whose content is a reference, not a copy:

```ts
type PlanCompareDocument = {
  entryA: string;              // history entry ids
  entryB: string;
  statementA: number;          // index of the plan artifact
  statementB: number;
};
```

The workspace reopens it after a restart. A trimmed entry shows "Run no longer in history". Opening the same pair again focuses the open tab; a different pair opens a new tab.

### Ways to open it

- Compare in the history editor (two selected rows).
- **Compare with Previous Plan** in the plan output: the current run against the most recent earlier entry with a plan for the same file, preferring the same intent, else any intent (with a warning). Disabled when there is none.
- The command palette (picks two entries).

### Layout

- **Header strip:** each side's time, connection, database and intent, and the statement totals (below) with deltas.
- **Two `GraphViewer`s side by side**, each in its plan's own layout. Selecting a vertex in one selects and reveals its match in the other.
- **Sidebar view**, only while the compare tab is active: the statement pickers, the warnings, and the property table of the selected pair (every property of both sides, with absolute and relative delta).

### Statement pairing

Each side picks one plan artifact. When both runs have the same number, they pair by index by default; otherwise statement 1 on each side. The pickers change it.

### Warnings

Shown, not blocking:
- The connection or database differ.
- One side is estimated and the other actual; actual-only metrics show "—" on the estimated side.

### Vertex matching

Default matcher (core), used when the dialect gives no `matchKey`:

1. The roots match.
2. Under a matched pair, a child of A matches a child of B with the same `kind` and the same object (well-known property ids `object`, `table`, `index`, when present); left over children match by sibling position when their `kind` agrees, or else stay unmatched.
3. Recurse into matched pairs.
4. Edges match through their matched end vertices.

Never match by vertex id across two plans: ids such as SQL Server `relop-<NodeId>` are stable within one plan only.

With a dialect `matchKey(vertex)`, children of a matched pair match by equal keys first, then by the default rules.

### Badges

A matched vertex gets a delta badge when:
- its `kind` or `label` changed (e.g. "Index Scan → Index Seek"), or
- a compare metric changed by at least 25% **and** by more than the metric's absolute minimum (e.g. 1 ms, 100 rows).

The colour comes from the metric's `direction`: better green, worse red, `neutral` uncoloured. Unmatched vertices get a dashed border and "Only in A" / "Only in B". Thresholds are constants in v1. The sidebar property table shows every delta, without thresholds.

The badges are added as `GraphVertexOverlay`s and `GraphVertexStyle` on copies of the two graphs, so `GraphViewer` needs no compare mode of its own beyond linked selection.

## Contract changes

### `GraphDocument.properties` (TS, Java, protocol)

```ts
type GraphDocument = {
  // ...existing
  /** Properties of the whole document, e.g. a plan's statement totals. Since 0.28 */
  properties?: GraphPropertyGroup[];
};
```

```java
public record GraphDocument(String id, String title, String description, GraphLayoutOptions layout,
    List<GraphVertex> vertices, List<GraphEdge> edges, List<GraphPropertyGroup> properties)
```

Keep a constructor without `properties` so existing backends and the SQL Server plugin compile unchanged. `BACKEND_PROTOCOL.md` §6.3.1 documents the field.

Statement totals use the group id `statement`. Core fills a `client` group itself (elapsed, rows from `QueryCompletedNotification.metrics`) and reads the root vertex's `estimatedCost` and `actualRows`. Well-known `statement` property ids, which a backend may send: `cpuMs`, `elapsedMs`, `logicalReads`, `physicalReads`, `memoryGrantKb`, `compileMs`, `warnings`.

### The compare hook (TS only)

```ts
type NativeQueryPlanSupport = {
  supportsQueryPlan: (file: FileEntity) => boolean;
  subscribe?: (listener: () => void) => Disposable;
  /** How to compare this engine's plans. Since 0.28 */
  compare?: QueryPlanCompareSupport;
};

type QueryPlanCompareSupport = {
  /** Metrics to compare, besides core's defaults; a metric with the same property id replaces core's. */
  metrics?: QueryPlanCompareMetric[];
  /** A key that identifies the same operator across two plans of this engine, e.g. operator + object. */
  matchKey?: (vertex: GraphVertex) => string | undefined;
};

type QueryPlanCompareMetric = {
  propertyId: string;          // a vertex or document property id
  direction: "lowerIsBetter" | "higherIsBetter" | "neutral";
  absoluteMinimum?: number;    // below this, no badge
};
```

Core defaults: `estimatedCost`, `estimatedCostPercent`, `actualElapsedMs`, `actualRowsRead`, `cpuMs`, `elapsedMs`, `logicalReads`, `physicalReads`, `memoryGrantKb` lower-is-better; `estimatedRows`, `actualRows` neutral.

The plan's engine is the history entry's `engineId`; core uses the `compare` of that engine's registrations.

## Later, in the SQL Server plugin

- `SqlServerShowPlanGraphConverter` fills `GraphDocument.properties` with the statement totals: `QueryTimeStats` (CPU, elapsed), `MemoryGrantInfo`, compile time, statement warnings; optionally `STATISTICS IO` reads.
- Its frontend registers `compare`: `matchKey` from physical operator + object/index, and metrics for its own properties.

## Tests

- Unit: the history store (append, trim, plan retention, corrupt lines skipped), the recorder (skips standalone, records failures), the matcher (same shape, Scan→Seek, extra and missing operators, dialect `matchKey`), the badge rules, statement pairing, "previous plan" lookup.
- Contract: Java `GraphDocument` serialises with and without `properties`; TS codec accepts both.
- Integration: a run with a plan lands in history; Compare with Previous Plan opens a compare tab with two graphs and the totals strip; a fake dialect's `compare` changes matching and badges.
