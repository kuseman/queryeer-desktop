# Core Flow v2: direction

Status: idea, planned for later. Not started.

Last updated: 2026-12-11

Builds on [CORE_FLOW_V1_ADR_SPEC.md](CORE_FLOW_V1_ADR_SPEC.md), which describes the paused v1 foundation.

## Summary

Finished well, flow can be a feature that sets Queryeer apart. That depends on positioning it as **shareable runbooks across engines**: interactive, multi-step investigations and checks that a team keeps in git and runs against its own connections. It should not become an ETL, automation or scheduling tool.

The v1 foundation gets the hard part right (portable files with per-machine connection mappings). It runs queries the wrong way, though: every engine needs its own flow node, values reach queries as pasted text, and results aren't shown in the normal output. v2 reworks that on top of the public plugin API.

## Why it is worth building

1. **Few tools do this.** Queryeer already talks to SQL databases, Elasticsearch, MongoDB and Kafka, and payloadbuilder joins across them. A flow chains those steps into something a user reruns. Example: find an order in SQL, look up its documents in Elasticsearch, check the Kafka topic, and stop if a condition fails. Today people do that by hand across several tools, or with one-off scripts.
2. **Flows are portable, which is the best idea in the v1 design.** A `.qflow` file holds symbolic refs such as `connection: sales-server`. Each machine maps them to its own local connections, per environment (dev, prod). A team keeps runbooks in git, and each person runs them against their own connections, with no secrets or machine-local ids in the file. Notebook tools mostly fail at this.
3. **The audience is already Queryeer's.** Support, operations and developers on call: "investigate customer X", "verify that deploy Y migrated the data". These tasks are repeated, multi-step and error-prone, which is where a runbook pays off.
4. **Text first.** Flows diff well, fit code review and are edited in an editor with completion and code lens. That suits the audience better than a visual canvas.

## What holds v1 back

- **Values are pasted into the query as text.** The executor renders `ctx` into the action text (`renderTemplate(action, { ctx })` in `core.flow/qflow-executor.ts`). That breaks on quoting and type differences, and invites injection.
- **Results aren't visible where users expect them.** By design (v1 ADR-005), results stay in the sidebar `ctx` view. `core.queryengine/flow-query-execution.ts` collects every row in memory and keeps only the first result set. Users of a query tool expect a grid.
- **Each engine has to build its own flow node.** The JDBC node (`jdbc.query`) was about 470 lines: connection picker, mapping, validation, code lens and a sidebar form. Every engine plugin would repeat that, and it ties engine plugins to core.flow internals. In 0.27 the JDBC node was removed for the F28 API split (the JDBC plugin must not import core.flow). The payloadbuilder node remains and imports core.flow the same way, so it needs the same decision when payloadbuilder moves to the plugins repo.
- **Overlap with payloadbuilder.** Payloadbuilder already joins data across engines in one query. Flow must be about *sequence*, not a second way to combine data.

## v2 direction

- **One generic `query` node over the public API.** The node stores the engine and a portable connection ref (and database etc. where the engine has them). It runs through `queryEngines.execute({ engineId, engineState, text })`, the standalone run added in 0.27: it runs on the given engine and state without touching the file's binding or session. Engines need no flow code, and flow itself can become a plugin like any other, which keeps the F28 split clean.
- **A small engine hook for connections.** The one engine-specific piece: a generic way for an engine to let the user pick a connection, and to resolve a portable ref to engine state on this machine. It reuses the connection picker each engine already has instead of a flow-only form. Environments and mappings stay as in v1, keyed by environment, engine and ref.
- **Results in the output panel.** Each node's results show in the normal outputs (grid, text), for example one tab per node, with all result sets. `ctx` keeps only small values for later nodes and `runIf`, not whole result sets.
- **Typed inputs and parameters.** Inputs the user is asked for when the flow runs (e.g. a customer id). Values from inputs or earlier nodes reach queries as bound parameters per engine, not as pasted text.
- **Markdown nodes** to explain the steps of a runbook.
- **A confirm step** before nodes that write, so a runbook can't change production data by accident.
- **Keep from v1:** the `.qflow` text format, stop on failure, `runIf`, run all / run to cursor / run node, code lens and the sidebar, environments and portable mappings.

## Out of scope

- Scheduling and background runs: a desktop app is a poor scheduler, and that path leads to rebuilding Airflow.
- Loops and general programming constructs.
- A visual node graph.
- ETL (moving data between systems).

## Open questions

- Which parameter syntax, and how each engine binds parameters (JDBC prepared statements, payloadbuilder variables, MongoDB and Elasticsearch query values).
- How results of many nodes appear in the output panel without clutter (one tab per node, a run history, or only the latest run).
- Whether flow becomes a separate plugin in the plugins repo, or stays in core and uses only the public API.
- What the connection hook looks like in the API, and whether the status bar's connection picker can be reused for it.
- What happens to v1 `.qflow` files (`payloadbuilder.query` nodes): convert them or drop them. v1 never shipped as finished, so no compatibility is promised.
