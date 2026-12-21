# Moving the JDBC and payloadbuilder engines to the plugins repository (0.28 and 0.29)

Status: decided 2026-12-20 (D1–D11). Work in progress: see the to-do.

This is step 4 of [PLUGIN_SERVICES_SPEC.md](PLUGIN_SERVICES_SPEC.md) and Phases 1 and 4 of the plugins repository's 1.0 plan (`queryeer-desktop-plugins/specs/v1-milestone.md`), done together. The to-do list is [RELEASE_0.28_TODO.md](RELEASE_0.28_TODO.md). 0.28.0 is a library-only release; 0.29.0 is the first desktop release with the engines as plugins (D2).

## Why

- Engine fixes should ship as plugin releases, not as core releases (Sonatype's quota is shared with payloadbuilder).
- `CORE_BOUNDARY.md` says query engines stay out of core. They are the last engines still in it.
- 0.27 prepared it: `context.services`, and engine frontends that compile against the public API alone (the `queryeer/package-boundary` lint rule, empty `allowed` lists).

## What moves and what stays

| Today in core | After the move |
|---|---|
| `backend-plugin-jdbc` (`queryengine.jdbc`) + frontend `core.queryengine.jdbc` | plugins repo `plugins/jdbc` |
| `backend-plugin-payloadbuilder-jdbc` (`queryengine.payloadbuilder.jdbc`) + frontend `core.queryengine.payloadbuilder.jdbc`: the payloadbuilder `jdbc` catalog | merged into `plugins/jdbc`, behind an optional dependency on payloadbuilder (D10); the bridge plugin goes away |
| `backend-plugin-payloadbuilder` (`queryengine.payloadbuilder`, with the filesystem and http catalogs) + frontends `core.queryengine.payloadbuilder`, `.filesystem`, `.http` | plugins repo `plugins/payloadbuilder`, one frontend bundle (see D5) |
| `backend-lib-queryengine-jdbc-foundation`, `@queryeer/jdbc-api` | move with `plugins/jdbc` (D11) |
| `backend-lib-queryengine-payloadbuilder-foundation`, `@queryeer/payloadbuilder-api` | move with `plugins/payloadbuilder` (D11) |
| `backend-lib-queryengine-sql-parser`, the built-in plugin `queryengine.sql.parser` | moves to the plugins repo as its own plugin (D8) |
| `backend-api`, `backend-contract`, `@queryeer/api` | stay in core and published (Maven Central, npm); `@queryeer/api` drops the engine types |
| JDBC driver management (`core.jdbcdrivers`, `renderer/jdbc-drivers`, `main/jdbc-drivers`, the runner's shared and native layers) | stays in core (decided in PLUGIN_SERVICES_SPEC, open decision 1) |

About 14.5k lines of TypeScript and the three Maven modules move, into two plugins. Nothing in `backend-core`, `backend-runner`, `backend-transport-stdio`, `backend-api` or `backend-contract` imports engine classes; the only references are id strings and comments.

## Decisions

### D1 One step: the move, the type removal and the bundling together

**Decided 2026-12-20.** Core's copies are deleted, and the plugins bundled from the catalog, with no desktop release in between that has both or neither (as the 1.0 plan says). The deprecation steps of PLUGIN_SERVICES_SPEC land with it:
- `jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu` and `payloadbuilderCatalog` leave the `PluginContext` type.
- The engine types move from `@queryeer/api` (`contracts/queryengine/Jdbc*`, `Payloadbuilder*`, `contracts/settings/TreeAction*`) into `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`, which then move to the plugins repo (D11). `@queryeer/api` no longer defines them.
- `PluginHost` keeps the four members at runtime, untyped, with a deprecation warning naming the plugin. They can no longer import the registries (the code is gone), so each one delegates to the service: `jdbcDialects` is `services.get(JDBC_SERVICE)?.dialects` for a plugin that depends on JDBC, and so on.

Rejected: a desktop release with both (built-in engines and published plugins), which keeps two copies for a release cycle and needs the runner to let an installed plugin replace a built-in.

### D2 Release order: 0.28.0 publishes only the libraries, 0.29.0 is the desktop release

The installer bundles the engines from the signed catalog (`bundle-plugins.mjs`), but the engine plugins can only be released once core's new API (`backend-api`, `backend-contract`, `@queryeer/api`) is on Maven Central and npm (plugins never release against snapshots, and npm has no snapshots). Today's `release.yml` picks the bundle before it publishes anything.

**Decided 2026-12-20:** a library-only release.
1. **Core 0.28.0, libraries only.** Create Release gets an input `libraries_only`. It tags `v0.28.0` as usual and marks the tag (for example in the annotated tag's message). `release.yml` reads the mark, runs `backend-verify`, `publish-maven-central` and `publish-npm`, and skips `bundled-plugins`, `build` and the GitHub Release (`publish`). No installers, no GitHub Release, so no user is offered 0.28.
2. **The plugins repo** releases `sql-parser`, `payloadbuilder` and `jdbc` against 0.28.0, publishing their APIs (D11), and then the dialects and catalogs that need the new ids.
3. **Core 0.29.0**, a normal release. Its installers bundle the engines from the catalog. Its release notes cover 0.28's features too (Query History, Compare Query Plans, the shared controls).

Before step 1, the plugins must already build and pass their tests against the snapshots (core's Maven `snapshot.yml`, npm through `file:`), so step 2 is only a version switch. A bug the 0.29 build finds is fixed in 0.29 itself.

Compared with splitting one release in two runs: no second run for an existing tag, and nothing in `release.yml` changes except skipping jobs. The cost is one more core release on the Sonatype quota, and 0.28 never reaching users. It's likely used only this once, so keep it to the one input.

**Sonatype quota for the round:** core 0.28.0, the three API deployments from the plugins repo (D11), and core 0.29.0: five, within the 7 a month. Plan it at the start of a month.

### D3 Plugin ids: keep the backend ids, accept the frontend ids changing, alias the old ones

An installed plugin's frontend id is its `plugin.json` id (`resolveExternalManifest`, `discovery.ts`). So the frontend id `core.queryengine.jdbc` becomes `queryengine.jdbc` whatever we choose, unless core makes an exception for these plugins.

**Decided 2026-12-20:**
- Keep the backend ids `queryengine.jdbc` and `queryengine.payloadbuilder` as the plugin ids. The dialects' and catalogs' `plugin.json` dependencies already name them. `queryengine.payloadbuilder.jdbc` goes away (D10); nothing outside core depends on it.
- Core aliases the old frontend ids for the 0.x series: `core.queryengine.jdbc` and `core.queryengine.payloadbuilder.jdbc` resolve to `queryengine.jdbc`, `core.queryengine.payloadbuilder` (and `.filesystem`, `.http`) to `queryengine.payloadbuilder`. Both the dependency check (`PluginValidation.ts`, exact ids today) and `services` visibility (`plugin-services.ts`, `isDependency`) use it. Without it, every released dialect and catalog plugin (frontend `dependencies: ["core.queryengine.jdbc"]`) is skipped with "Missing dependency", and `services.require(JDBC_SERVICE)` throws.
- The plugins repo's next releases switch their frontend dependencies to the new ids, so the alias can go at 1.0.
- `dev-plugin-folders.ts` reserves the `queryengine.` prefix; drop it from `RESERVED_ID_PREFIXES` (a developer folder still can't replace a built-in: the runner refuses that by id).
- The moved plugins keep `queryengine.*` ids rather than `com.queryeer.*`. The plugin schema allows it.

Settings and workspaces carry over with no migration, because nothing persisted is keyed by plugin id:
- settings files are `<settingsDir>/<moduleId>.json`, and the moved plugins keep their module ids (`core.queryengine.jdbc`, `core.queryengine.payloadbuilder`, `core.queryengine.payloadbuilder.environments`), which the backends also read by name;
- file bindings store engine ids (`jdbc`, `payloadbuilder`), and file metadata and view state use string keys (`core.queryengine.jdbc.database`, `jdbc.navigation.selectedDatabase`, `payloadbuilder.catalogs`);
- command ids, `when` expressions and secrets don't depend on the plugin id.

To check: whether any persisted list (disabled plugins, upgrade report, observability) holds the old frontend ids.

### D4 Versions

Every dialect and catalog declares `queryengine.jdbc` / `queryengine.payloadbuilder` `">=0.27.0 <1.0.0"`, which built-ins match today with the backend version. **Decided 2026-12-20:** the moved plugins start at 0.28.0 and are then versioned on their own, staying below 1.0 until the dependents widen their ranges.

### D5 Plugin layout in the plugins repository

- Two plugin folders, each with `plugin.json`, `backend/`, `frontend/`, `README.md`:
  - `plugins/jdbc`: the backend bundles and exports `jdbc-foundation` (as today), H2 and payloadbuilder's `catalog-jdbc`; depends on `queryengine.sql.parser`, and optionally on `queryengine.payloadbuilder` (D10).
  - `plugins/payloadbuilder`: bundles payloadbuilder-core, catalog-fs and catalog-http, exports the payloadbuilder foundation and `se.kuseman.payloadbuilder.api.`; depends on `queryengine.sql.parser`. **Decided 2026-12-20:** the filesystem and http frontends merge into this plugin's frontend (one ZIP has one frontend module and one id); they register their catalog contributions from its `activate`.
- Each is one plugin jar plus `lib/`, which `package-plugin.mjs` already handles.
- `plugin.json` gains what installed plugins need and built-ins didn't have: `backend.apiVersion`, `backend.minJavaVersion`, `frontend.apiVersion`, `categories`.
- The payloadbuilder version (1.19.0) is set per plugin, as the catalog plugins do.
- Frontend: esbuild like the other plugins. Two code changes are needed:
  - the nine `import "./x.css"` become text imports injected at activation (as MongoDB does);
  - `e instanceof BackendNotReadyError` (`jdbc-navigation-store.ts`) becomes `isBackendNotReadyError(e)`, since the plugin bundles its own copy of the API.
- CI: one workflow per plugin, the release checkboxes, and the `release-plugin.yml` choices. The release form then has 11 inputs (10 plugins and the increment). GitHub's limit was 10 for a long time: check it, and if it still holds, replace the checkboxes with a text input listing the plugins.
- The foundations become modules of the plugins repo's Maven reactor, and the npm packages workspaces (D11). `plugins/sql-parser` is backend-only.

### D6 What installed engines change for users

Built-ins and installed plugins behave differently in the runner (`BuiltinPluginDiscovery`, `BackendRunnerModule`):
- a built-in that fails to load stops the backend; an installed one is skipped with a reason;
- safe mode loads built-ins only, so safe mode has no engines;
- users can disable or uninstall the engines, and an uninstall is remembered (the bundled install won't bring them back).

**Decided 2026-12-20:** accept all three; it is what "engines are plugins" means. Check what a `.sql` or `.plbsql` file shows when its engine is missing, and give it a clear message with a way to install the plugin.

Fresh installs and offline installs still get the engines: they're bundled.

### D7 Core's own consumers

PLUGIN_SERVICES_SPEC open decision 3: core code that still knows about JDBC. **Decided 2026-12-20:** as below, and done first, on `feature/api-0.28`, while the engines are still in core: each is small and loosens the coupling before the move.

| Where | What | Change |
|---|---|---|
| `PluginHost.ts` imports from `core.queryengine.jdbc` and `core.queryengine.payloadbuilder` | the deprecated members | delegate to the services (D1) |
| `core.explorer/ExplorerView.tsx` | read `core.queryengine.jdbc.connections` for a file's connection colour | **Done 2026-12-20:** the explorer takes each open file's colour from the tab header styles, as its tab does (JDBC already registers its connection colour there). New API: `accentColor` on `TabHeaderStyle` and the optional `layout.listTabHeaderStyles()`; the combining moved from `EditorTabs` to `core.layout/tab-header-style.ts` |
| `core.queryengine/sql-completion-language.ts`, `sql-hover-language.ts`, `symbol-action-invoke.ts` | read file metadata `core.queryengine.jdbc.database` | **Done 2026-12-20:** they read `FILE_DATABASE_METADATA_KEY` (`core.queryengine.database`, `@queryeer/api`, with `fileDatabase(file)`). JDBC writes it next to its own key, which stays for `when` expressions |
| `core.queryengine/template-registries.test.ts` | imports the JDBC tree-action registry | moves with the plugin |
| `core.plugins/plugin-categories.ts`, `when-expression-language.ts`, `output.table`, `core.flow` | labels, descriptions and the unloaded flow | no change (strings only) |

### D8 The SQL parser

`backend-lib-queryengine-sql-parser` is both a published library and the built-in plugin `queryengine.sql.parser`. Its users are the two engines (payloadbuilder passes `TreeSitterSqlParseFunction` to its engine and uses `SqlCompletionSlot`) and the postgres plugin (`SqlStatementSplitter`); nothing in core. Kept in core, a parser fix would need a Queryeer release, which is what the move is meant to end.

**Decided 2026-12-20:** it moves as its own backend-only plugin, `plugins/sql-parser` (id `queryengine.sql.parser` kept), bundled like the engines, and owned by the JDBC family:
- **A separate plugin, not part of the jdbc plugin.**
  - Payloadbuilder would otherwise have to depend on jdbc. With jdbc's optional dependency on payloadbuilder (D10), that is a cycle when both are installed.
  - tree-sitter (`io.github.bonede`) is JNI with the native library in its jar, and a native library loads in one class loader only. So exactly one plugin must own and export it; jdbc and payloadbuilder can't each bundle a copy.
- **Owned and released with jdbc.** It lives next to `plugins/jdbc`, has the same owner, and is released in the same run as jdbc when it changes (one Create Plugin Release with both ticked). Its version is its own, not tied to jdbc's, so an unchanged parser isn't released. Payloadbuilder and postgres raise their lower bound on `queryengine.sql.parser` only when they use something new.

### D9 Tests

- **The payloadbuilder engine's tests** use `backend-plugin-payloadbuilder-jdbc` (test scope) for queries on the `jdbc` catalog. Those tests move to the jdbc plugin, which then has payloadbuilder as a test dependency.
- **Engine tests that use unpublished `backend-core` classes:** `JacksonPayloadMapper` (8 test classes), `MapperUtils` and `DefaultLargeValueStore`. **Decided 2026-12-20:** a published test-support artifact from core, `backend-testkit` (test scope), so engine tests and third-party plugins test the same way. It is published with `backend-api`.
- **Core tests that run the engines:**
  - `main/backend/backend-integration.test.ts` runs the real payloadbuilder engine. It moves to the plugins repo, or becomes a protocol-fixture test.
  - `packaged-backend.integration.test.ts` checks the staged built-ins; it keeps working with fewer.
  - `discovery.test.ts`, `PluginHost.test.ts` and `plugin-services.test.ts` change with D1 and D3.
  - `protocol-fixtures/backend/*` and `protocol-fixtures/jdbc/connection-settings.json` stay as contract fixtures; the JDBC tests that read them get a copy or read them from the published contract.
  - Runner tests use id strings in temporary manifests only.
- Core's checks (`npm run typecheck && lint && build && test:integration`, `mvnw verify`) must pass with no engine in the tree: the 1.0 plan's exit criterion.

### D10 The payloadbuilder JDBC catalog lives in the jdbc plugin

**Decided 2026-12-20.** `queryengine.payloadbuilder.jdbc` goes away. The `jdbc` catalog becomes part of the jdbc plugin, behind an optional dependency on payloadbuilder, the way MongoDB, Elasticsearch and Kafka have their catalogs. This reverses decision 2 of the plugins repo's `specs/engine-catalogs.md` (2026-11-19, a bridge plugin), which was taken while JDBC was a built-in.

- `plugin.json`: `{ "id": "queryengine.payloadbuilder", "version": ">=0.28.0 <1.0.0", "optional": true }`. A range that doesn't match counts as absent, with a warning (engine-catalogs decision 3).
- Backend: `DependencyExtension.whenDependencyActive(context, "queryengine.payloadbuilder", "<catalog class name>", ...)`, as `MongoBackendPlugin` does. The catalog class is named, not referenced, so payloadbuilder's types load only when it is active. It registers `JdbcCatalogProvider` (catalog id `jdbc`, unchanged) with `PayloadbuilderCatalogProviderRegistry`, using the plugin's own `JdbcRuntimeService` and `JdbcSqlEditorServices` directly rather than through services. `payloadbuilder-catalog-jdbc` goes into the plugin's `lib/`; the payloadbuilder foundation and API come from payloadbuilder's exports.
- Frontend: the `core.queryengine.payloadbuilder.jdbc` code moves into the jdbc frontend. It registers with `context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs.registerContribution(...)`, and reads the connections directly instead of through `JDBC_SERVICE`. The frontend manifest declares payloadbuilder as an optional dependency, so the service is visible.
- Users' catalog settings carry over: instances keep catalog id `jdbc`.
- One plugin fewer to release, bundle and keep in step, and JDBC works on its own when payloadbuilder is disabled.

### D11 The engine APIs move with their engines, published from the plugins repo

**Decided 2026-12-20.** `jdbc-foundation` and `@queryeer/jdbc-api` move with the jdbc plugin, `payloadbuilder-foundation` and `@queryeer/payloadbuilder-api` with the payloadbuilder plugin, and the `sql-parser` library with its plugin (D8). Nothing in core uses them (`backend-core` has only a test dependency on `jdbc-foundation`; no core code outside the engine folders imports the npm packages). Kept in core, any engine change that touches its API would still need a Queryeer release. Core is then left with `backend-api`, `backend-contract`, `backend-testkit` and `@queryeer/api`: a Queryeer release is needed only when those change.

They're published from the plugins repo, with their plugin (the 1.0 plan's §6):
- **Same version and tag as the plugin.** `jdbc/v0.28.0` publishes the jdbc ZIP, `jdbc-foundation` 0.28.0 and `@queryeer/jdbc-api` 0.28.0. The versions continue above core's 0.27.0, and the artifact ids and Java packages stay, so dependents change only their version.
- **Only when the API changed.** A plugin release whose API module has no commits since the plugin's previous tag publishes no artifacts, and dependents stay on the last published version. This keeps Sonatype releases to API changes. (Gaps in the API's versions are fine.)
- **Order inside a release:** the API to Central and npm first, then the GitHub Release with the ZIP. Dependents are released afterwards, against the published API.
- **Inside the repo, between releases,** the dialects and catalogs build against the API modules in the reactor and workspaces. A dependent is released only once the API version it uses is published, like the rule for core today. **Revised 2026-12-21:** no `-SNAPSHOT` between releases, as for every plugin there: an API keeps its plugin's version, and a dependent pinned at an API's in-repo version is refused until that version is tagged and the API unchanged since (`plugin-apis.mjs --check-pins`).
- A dependent that uses something new in its engine's API also raises its `plugin.json` lower bound (`queryengine.jdbc >=0.29.0`).

What the plugins repo needs (the user sets up the secrets and keys):
- Maven Central: the Central token and a GPG signing key as secrets; `release.yml`'s Maven steps from core (dry run, refusing duplicate uploads, recovery); flattened published POMs, since the root POM is `0-SNAPSHOT` (`flatten-maven-plugin`); no "prepare for next development iteration" step (revised 2026-12-21, above).
- npm: the trusted publisher of `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` moved to the plugins repo's workflow on npmjs.com, `repository.url` changed (provenance), and the staged publish with approval as core has it.
- `plugin-version.mjs` and the release workflows learn the API modules of a plugin.

## Core changes, in order

1. Generic replacements for ExplorerView and the SQL language features (D7). First: small and independent.
2. Types out of `@queryeer/api` into the engine API packages, `PluginContext` members removed from the type, the runtime shim through services (D1).
3. Frontend id aliases, `RESERVED_ID_PREFIXES`, the missing-engine message (D3, D6).
4. `backend-testkit` (D9).
5. Remove from core:
   - the Maven modules `backend-plugin-jdbc`, `backend-plugin-payloadbuilder`, `backend-plugin-payloadbuilder-jdbc`, `backend-lib-queryengine-jdbc-foundation`, `backend-lib-queryengine-payloadbuilder-foundation` and `backend-lib-queryengine-sql-parser`, and the test dependencies on them in `backend-core/pom.xml`;
   - the dev manifests `plugins/builtin/queryengine.{jdbc,payloadbuilder,payloadbuilder.jdbc,sql.parser}`;
   - the five frontend folders (and the empty `core.queryengine.jdbc.filebased`);
   - the npm packages `packages/jdbc-api` and `packages/payloadbuilder-api`.
   `backend-catalog.mjs` then stages only the remaining built-ins. If none are left, `BuiltinPluginDiscovery` must accept an empty set (today it is fatal).
6. `bundled-plugins.json` gains `queryengine.sql.parser`, `queryengine.jdbc` and `queryengine.payloadbuilder`.
7. `release.yml` and `create-release.yml`: the `libraries_only` input (D2); the foundations, the parser and the two npm packages leave the version bumps and the Maven and npm publishing.
8. Docs: `DEVELOPMENT-PLUGIN.md` (upgrading to 0.29: the new frontend ids, types from the engine packages), `CORE_BOUNDARY.md`, PLUGIN_SERVICES_SPEC (step 4 done, open decisions 2 and 3 settled), `QUERYENGINE_PLUGIN_MIGRATION_PLAN.md` marked superseded, the release notes; in the plugins repo `v1-milestone.md`, `API-GAPS.md` F28 and `engine-catalogs.md` (decision 2 reversed, D10).

Steps 1 to 4 can be done and tested while the engines are still in core. The plugins repo copies the code (with history if wanted, `git filter-repo`) and builds against the core snapshots before step 5. Steps 5 to 7 come before the 0.28.0 library release, so it no longer publishes the moved artifacts.

## Risks

- **Two copies while the work is in progress.** Once the plugins repo has its copy, an engine fix must go to both until step 5. Do steps 5 to 7 soon after the copy.
- **The release order (D2) is new.** Dry-run both: `release.yml` with the library-only mark (`dry_run`), and `bundle-plugins.mjs` against a catalog that holds the engine plugins, before 0.29.
- **Publishing from a second repository.** Signing, flattened POMs and npm provenance are new there. Dry-run the plugins repo's Maven and npm publishing before the real 0.28 round, and keep core's recovery steps.
- **Released dialects and catalogs on 0.29.** They must keep working without a new release: the aliases (D3) and the version ranges (D4) cover it. Test the released ZIPs, not only the repo's head.
- **Class loading.** The engines go from built-in to installed; their exports and the shared driver layer must behave the same. The runner already treats both with the same discovery and class loaders, but test a JDBC query with an installed driver, and a payloadbuilder JDBC catalog query, from installed ZIPs. Also test the jdbc plugin with payloadbuilder disabled: the JDBC engine works, and no payloadbuilder class is loaded.
