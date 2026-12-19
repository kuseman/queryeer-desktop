# Query History and Plan Compare Spec

**Status:** designed 2026-12-18 and built on branch `compare_query_plans` for 0.28. Core ships first; the SQL Server dialect (queryeer-desktop-plugins `plugins/sqlserver`) fills in richer data in a release of its own.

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

## Two plugins

Query History and Plan Compare are two core plugins, and the dependency runs one way: compare uses the history; the history knows nothing of compare.

- `core.queryengine.history` (`plugins/core.queryengine.history`): records runs, keeps them through main's store, and has the history tab, its sidebar, its limits and a run's plan tab. Other plugins get its runs with `context.services.require(QUERY_HISTORY_SERVICE)`, a `QueryHistoryApi` (`list`, `getRun` (a run with its plan graphs), `subscribe`, `open({ withPlanOnly })`, `registerToolbarAction`), from its `api.ts`, which also holds the helpers about runs others need (`isRunOfFile`, `queryFileRef`, `runLabel`). Nothing else of the history is imported by another plugin.
- `core.queryengine.plancompare` (`plugins/core.queryengine.plancompare`): the compare tab and sidebar, Compare with Previous Plan, Compare Query Plans…, and Compare Plans in the history's toolbar (a toolbar action it registers); and the matching, diffing and decorating of two plans, which know nothing of the history. Without it the history works on, with no Compare Plans button.

Both are entries of `eslint/package-boundaries.json`: the lint rule lets each import only `@queryeer/api` and the `core.queryengine` (and other) internals listed there, the gaps to close before either can become a package of its own. Compare's entry lists the history's `api`; the history's lists nothing of compare.

A plan is drawn the same way in all three places, the query output's Plan, a history run's plan tab and Compare: with core's `QueryPlanGraph` (`core.queryengine/query-plan`), a `GraphViewer` with the operators' icons, its selection in the query plans' interaction store. The output and the history's tab also share `QueryPlanStatements`, the statement list beside the plan; it is the same component, so a change to it shows in both. All three show `QueryPlanMessage` in place of a plan that is read, gone or missing. The assistant's plan tools see only the active query file's latest plan, the output's: a plan in a history or compare tab is not offered to the assistant (later, if wanted).

## Query History

### What is recorded

Every editor run: Execute, Execute selection, Estimated Plan, a run with Actual Plan on. The recorder listens with `QueryEngineService.onQueryEvent` and skips runs whose execution params are `standalone` or `scheduled` (a schedule would fill the history), and runs whose file id matches no open file (`executeAndCollect`). The connection and database come from the first result set's metadata (`Connection`, `Database`) when the engine sends it, else from `engineState.connectionId` / `engineState.database` or the file's engine binding.

```ts
type QueryHistoryEntry = {
  id: string;                  // uuid
  queryExecutionId: string;
  fileId: string;
  fileUri?: string;            // absent for an unsaved file
  fileName: string;
  engineId: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  text: string;                // what ran: the selection when a selection ran; cut at 256 KB
  textTruncated?: true;        // when the text was cut
  intent: "query" | "plan.estimated" | "plan.actual";
  startedAt: string;           // ISO
  durationMs?: number;         // QueryCompletedNotification.metrics
  rowCount?: number;
  resultSets?: { rowCount: number; columnCount: number }[];  // each result set: rows received, columns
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
- Per user, across workspaces; entries carry `fileId` and `fileUri` for filtering (Queryeer has no workspace id). A run is of a file when it has the file's `fileId`, or, for a saved file, its `fileUri`: a tab gets a new `fileId` each time a file opens, also after a restart. "This file", Compare with Previous Plan, Go to File and Open in New Tab all match this way.
- Limits, all settings under Query Engine → Query History (`QueryHistoryLimits`, sent to main with `configureQueryHistory` once settings have loaded, and a change once it has stayed the same for 5 seconds, since Settings saves a number while it is typed; the store trims to them at the next run, trims nothing until it has them, and lists every entry on disk):
  - `core.queryengine.history.maxEntries`: the last N entries (default 1000). The file is rewritten only once it is a tenth over.
  - `core.queryengine.history.maxPlans`: plans for the last M entries that have plans (default 100).
  - `core.queryengine.history.maxAgeDays`: entries that started longer ago than this go (wherever they are in the file), with their plans (default 90; 0 keeps them however old).
  - `core.queryengine.history.maxPlanMegabytes`: the plan files together take at most this much disk space; the oldest plans go first, the newest run's always stay (default 100; 0 for no limit).
  An entry whose plans were trimmed keeps `planCount` but shows "Plan gone" (tooltip "Plan no longer kept").
- Commands: Clear Query History, Open Query History Settings; both also buttons in the filters panel's title (🗑 and ⚙). Setting: `core.queryengine.history.enabled` (default on).

### The history editor

A virtual file of MIME type `application/x-queryeer-query-history`, like Observability: one tab, opened by the "Query History" command (palette and Tools menu). The plan output itself has no way in: Compare Plans in the query editor's toolbar covers comparing.

- Editor: a full-width table, newest first: time, file, connection/database, duration, rows, status, plan icon, the start of the SQL. A SQL preview of the selected row.
- Row actions: Go to File (the run's tab while its file is open, found by id or after a restart by path; else the saved file opened again; disabled for a never-saved file that is closed), Open in New Tab (like the run's file while it is open, else bound to its engine and connection), Copy SQL, Show Plan (one tab for the run, `application/x-queryeer-history-plan` at `queryhistory://plan/<entryId>` with the entry referenced in its `persistentViewState`; its statements to pick from like the query output's plan view), Delete. Double-click or Enter goes to the file (Open in New Tab when it can't); Delete deletes.
- Not in v1: Insert at Cursor. With the history tab active there is no text editor to insert into; it needs the last query editor, which `ContextChain` may give later.
- Two rows selected, both with plans: Compare.
- A sidebar view, only while the history tab is active (`when: activeFile?.mimeType == 'application/x-queryeer-query-history'`): This file / All, connection, status, has plan, text search, date range.

## Plan Compare

### The compare file

A virtual file of MIME type `application/x-queryeer-plan-compare`, uri `plancompare://compare/<entryA>/<entryB>` (one tab per pair). Its reference, not a copy, is kept in its `persistentViewState` (key `core.queryengine.plancompare`), like a Timeseries dashboard's:

```ts
type PlanCompareDocument = {
  entryA: string;              // history entry ids
  entryB: string;
  statementA?: number;         // index of the plan artifact; none yet: see below
  statementB?: number;
  title?: string;              // shown by a restored tab before the history is read
};
```

The editor and its sidebar share a session per tab (`compare-session.ts`): the two runs read from the history, the statements, the selection and the comparison of the chosen statements, computed once per pair. A closed tab's session goes.

A new tab, with no statements chosen, opens on the first statement whose plans differ (an operator changed or is in one plan only, or a change big enough for a badge), when both runs have as many statements; otherwise, or when none differ, on the first. The statements it opened on are kept with the tab. A statement opens with the root of A selected, and its match in B, so the sidebar shows the statement's operator first. A swap button (the totals' corner) makes B the run compared against: the tab keeps the swapped pair, under its first uri.

The workspace reopens it after a restart. A trimmed entry shows "A run of this comparison is no longer in the query history." (or, for trimmed plans, that the plan is no longer kept). Opening the same pair again focuses the open tab; a different pair opens a new tab.

### Ways to open it

- Compare in the history editor (two selected rows).
- **Compare with Previous Plan** (toolbar "Compare Plans" next to Estimated Plan and Actual Plan, and the palette): the file's latest run with a plan against the most recent earlier one, preferring the same intent, else any intent; warned when one plan is estimated and the other actual (a plain run with plans and Actual Plan both have actual numbers, so they compare without a warning). Further warnings: different connections, databases or query engines. With nothing to compare it says what to do instead of being disabled: no context value says whether the history has an earlier plan.
- **Compare Query Plans…** in the palette: opens the history with "Only runs with a plan", to select two.

### Layout

- **Header strip:** each side's time, connection, database and intent, and the statement totals (below) with deltas.
- **Two `GraphViewer`s side by side**, each in its plan's own layout. Selecting a vertex in one selects and reveals its match in the other.
- **Sidebar view**, only while the compare tab is active: the statement pickers, the warnings, and the property table of the selected pair (every property of both sides, with the change as a factor, e.g. "22.5× less").

### Statement pairing

Each side picks one plan artifact. When both runs have the same number, they pair by index by default; otherwise statement 1 on each side. The pickers change it.

### Warnings

Shown, not blocking:
- The connection or database differ.
- One side is estimated and the other actual; actual-only metrics show "—" on the estimated side.

### Vertex matching

Default matcher (core), used when the dialect gives no `matchKey`:

The tree: each vertex's first edge to another vertex goes to its parent. Edges go from child to parent (the SQL Server converter) or from parent to child; the direction that gives fewer roots wins. Later edges, such as a spool's edge to the spool it reads, are not part of the tree. The operator is the vertex `label` (SQL Server: the physical operator); the object is the `table` (else `object`) property, the index the `index` property.

1. The roots pair up, by the rules below.
2. Under a matched pair, the children of A and B pair up, rule by rule, each rule over the children still left, in their order:
   1. the dialect's `matchKey`, when it gives the same key;
   2. the same operator and the same object with index;
   3. the same operator;
   4. the same object, another operator (a scan that became a seek of the same table);
   5. when one child is left on each side, those two.
3. The rest stays unmatched: "Only in A" / "Only in B". Recurse into matched pairs.
4. Edges match through their matched end vertices.

Never match by vertex id across two plans: ids such as SQL Server `relop-<NodeId>` are stable within one plan only.

With a dialect `matchKey(vertex)`, children of a matched pair match by equal keys first, then by the default rules.

### Badges

A matched vertex gets a delta badge when:
- its `kind` or `label` changed (e.g. "Index Scan → Index Seek"), or
- a compare metric changed by a factor of at least 1.25 **and** by more than the metric's absolute minimum (e.g. 1 ms, 100 rows).

A change is the larger value over the smaller, with whether B is less or more ("22.5× less", swapped "22.5× more"; "from 0" and "to 0"), so a comparison and its swap show the same numbers and badges. A percentage of A would not: 900 → 40 is −96%, 40 → 900 is +2150%.

The colour comes from the metric's `direction`: better green, worse red, `neutral` uncoloured. Unmatched vertices get a dashed border and "Only in A" / "Only in B". Thresholds are constants in v1. The sidebar property table shows every delta, without thresholds.

The badges are drawn on copies of the two graphs, so `GraphViewer` needs no compare mode of its own: the border colour (`GraphVertexStyle.borderColor`: green better, red worse, amber another operator, grey one side only), the biggest change appended to the vertex `description` (e.g. "was Hash Match · 22.5× less actual elapsed"), and an overlay whose tooltip lists every change. `GraphViewer` overlays are small icons without text. Linked selection goes through the graphs' interaction store, under an id per side.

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

Statement totals use the group id `statement`. Core adds the run's `durationMs` and `rowCount` (from `QueryCompletedNotification.metrics`) to the totals when the run had one plan, where they are the statement's own; it reads the root vertex's `estimatedCost` and `actualRows`. Well-known `statement` property ids, which a backend may send: `cpuMs`, `elapsedMs`, `logicalReads`, `physicalReads`, `memoryGrantKb`, `compileMs`, `warnings`.

### The compare hook (TS only)

```ts
type NativeQueryPlanSupport = {
  supportsQueryPlan: (file: FileEntity) => boolean;
  subscribe?: (listener: () => void) => Disposable;
  /** How to compare this engine's plans: the same for all its plans, or by the run (e.g. by its connection's dialect). Since 0.28 */
  compare?: QueryPlanCompareSupport | ((run: QueryPlanCompareRun) => QueryPlanCompareSupport | undefined);
};

/** The run of a plan, from the history: its file may be closed by then. */
type QueryPlanCompareRun = { engineId: string; connectionId?: string };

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

Core defaults: `estimatedCost`, `estimatedCostPercent`, `actualElapsedMs`, `actualRowsRead`, `cpuMs`, `elapsedMs`, `logicalReads`, `physicalReads`, `memoryGrantKb`, `compileMs`, and the totals' `durationMs` lower-is-better; `estimatedRows`, `actualRows` and the totals' `rowCount` neutral.

The compare support is the engine of run A's, else run B's, for when the two runs used different engines.

The plan's engine is the history entry's `engineId`; core uses the first `compare` of that engine's registrations that gives one for the run.

JDBC has one engine for every dialect, so a JDBC dialect gives its own: `JdbcDialectContribution.queryPlanCompare?: QueryPlanCompareSupport`. The JDBC engine's `compare` takes the dialect of the run's connection.

## Later, in the SQL Server plugin

- `SqlServerShowPlanGraphConverter` fills `GraphDocument.properties` with the statement totals: `QueryTimeStats` (CPU, elapsed), `MemoryGrantInfo`, compile time, statement warnings; optionally `STATISTICS IO` reads.
- Its frontend sets `queryPlanCompare` on its JDBC dialect contribution: `matchKey` from physical operator + object/index, and metrics for its own properties.

## Tests

- Unit: the history store (append, trim, plan retention, corrupt lines skipped), the recorder (skips standalone, records failures), the matcher (same shape, Scan→Seek, extra and missing operators, dialect `matchKey`), the badge rules, statement pairing, "previous plan" lookup.
- Contract: Java `GraphDocument` serialises with and without `properties`; TS codec accepts both.
- Integration: a run with a plan lands in history; Compare with Previous Plan opens a compare tab with two graphs and the totals strip; a fake dialect's `compare` changes matching and badges.
