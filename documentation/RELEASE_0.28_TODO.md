# Queryeer 0.28 and 0.29: to-do

Started 2026-12-20. The main goal is moving the JDBC and payloadbuilder engines to the plugins repository: [ENGINE_MOVE_SPEC.md](ENGINE_MOVE_SPEC.md). 0.28.0 is a library-only release (Maven Central and npm, no installers); 0.29.0 is the desktop release with the engines bundled as plugins (D2). Tick items off here as they land.

Issue references are written in full: `kuseman/queryeer-desktop#N` (core) and `kuseman/queryeer-desktop-plugins#N` (plugins).

## Done on `feature/api-0.28`

- [x] `GraphDocument.properties` and a `compare` hook on query plan support; `queryPlanCompare` for JDBC dialects (`5c17df18`)
- [x] `context.components.Button`, `Select` and `TextField`; core's own tools use them (`8ccf9dab`, `1dac2ff5`)
- [x] Query History, `core.queryengine.history` (`e0527881`)
- [x] Compare Query Plans, `core.queryengine.plancompare` (`474e99cf`, `fcfb09fe`)

## Decisions (all taken 2026-12-20, see ENGINE_MOVE_SPEC.md)

- [x] D1 no desktop release with both or neither: move, type removal and bundling together
- [x] D2 0.28.0 library-only (Create Release input `libraries_only`), 0.29.0 the desktop release
- [x] D3 keep the backend ids, alias the old `core.queryengine.*` frontend ids for 0.x
- [x] D4 the moved plugins start at 0.28.0
- [x] D5 two engine plugins; payloadbuilder's filesystem and http frontends merge into it
- [x] D6 users may disable or uninstall the engines; safe mode has none; a clear message when a file's engine is missing
- [x] D7 core stops naming JDBC (ExplorerView, SQL completion/hover/symbol actions), done first
- [x] D8 the SQL parser is its own plugin, owned by the JDBC family, released in the same run as jdbc when it changes
- [x] D9 `backend-testkit`, published from core
- [x] D10 the payloadbuilder JDBC catalog lives in the jdbc plugin, behind an optional dependency; no bridge plugin
- [x] D11 the foundations, the parser library and the engine npm packages move with their engines and are published from the plugins repo, with their plugin's version, only when the API changed

## 1. Core, first (D7)

- [x] ExplorerView's colours from the tab header styles (`layout.listTabHeaderStyles()`, since 0.28), not from `core.queryengine.jdbc.connections`; a typed `accentColor` on `TabHeaderStyle` (the host draws it on tabs and explorer rows; the old `tab-accent` / `--tab-accent-color` still work); a failing style is skipped on its own
- [x] `FILE_DATABASE_METADATA_KEY` (`core.queryengine.database`) for `sql-completion-language`, `sql-hover-language` and `symbol-action-invoke`; JDBC writes it next to its own key (restored files get it from JDBC's sync on load)
- [x] Plugin guide §19 and the 0.28 release notes
- [x] Reviewed by an unanchored subagent; fixed: MongoDB-style own accent classes weren't seen (now `accentColor`), stale metadata in explorer rows, one failing style dropping every colour; documented that the database key belongs to the bound engine

## 2. Core, while the engines are still in the tree

- [x] Engine types move into `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` (`git mv`, with history); `@queryeer/api` drops them, keeps `JdbcDriverExtension` (drivers are core's), which `@queryeer/jdbc-api` re-exports. The app depends on the two packages; root `build:api` builds all three, in order, for typecheck and tests; Vite aliases them to source
- [x] `jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu`, `payloadbuilderCatalog` leave the `PluginContext` type; `PluginHost` provides them through the services (`deprecated-engine-members.ts`: getters on the finished context, undefined without a dependency on the engine), warns once per member in the plugin's Console log, and no longer imports from the engine folders
- [x] The payloadbuilder-catalog example uses `@queryeer/payloadbuilder-api` and the service; CI packs the engine packages from source with `@queryeer/api` for the examples
- [x] D1 reviewed by an unanchored subagent; fixed: create-release bumps the examples' engine package ranges too (until they leave), the three packages clean `dist` before building (a stale `dist` hid removed paths), `react` as an optional peer of the engine packages, stale READMEs, comments and test fakes. Accepted: an old plugin without a dependency on the engine gets `undefined` for the removed members (warned)
- [x] Frontend id aliases in the dependency check, `isDependencyActive` and `services` visibility (D3): `MOVED_PLUGIN_IDS` / `resolveDependencyId` in `PluginValidation.ts`; old ids warn, and the new ids already resolve to the built-ins
- [x] Developer folders: `core.` and the built-in backend ids (`BUILTIN_BACKEND_PLUGIN_IDS`, checked against `plugins/builtin` by a test) are reserved, not the `queryengine.` prefix
- [x] A clear message, with a way to install, when a file's engine plugin is missing (D6): `core.queryengine/missing-engine-notice.ts`, "Open Plugin Manager" (a toast at first, a bar above the editor since 2026-12-21, below)
- [x] `backend-testkit` (D9), published with `backend-api` (no `skipPublishing`): `TestPayloadMapper` (with `JSON_MAPPER`) and `InMemoryLargeValueStore`, built only on `backend-api`; `backend-core`'s `TestkitParityTest` runs them against `JacksonPayloadMapper` and `DefaultLargeValueStore` so they can't drift. The jdbc, payloadbuilder and sql-parser tests use it instead of `backend-core`
- [x] Persisted lists: disabled and uninstalled ids live in the lock document, which never held the built-ins; observability stores only its section; settings are keyed by module id, which the plugins keep. Nothing to migrate
- [x] `isBackendNotReadyError` instead of `instanceof` in `jdbc-navigation-store.ts`; CSS: the moved plugins load `.css` as text and inject it, as MongoDB does (esbuild `--loader:.css=text`), no core change
- [x] Reviewed by an unanchored subagent (the items above); fixed: the missing-engine message fired for each file a restored workspace opens (now only the file still active after 500 ms), two messages for one missing plugin, the docs promising a warning for old ids that 0.28 can't give (the old ids still exist), `isDependencyActive` across all of a moved plugin's ids
- [x] The missing-engine message is a bar above the text editor of each such file (2026-12-21, after testing: a toast at startup was easy to miss and shown once), with Open Plugin Manager; it goes when an engine registers (an open file then needs reopening to get the query editor; engines register only at startup, before the workspace is restored). Core-internal hook `core.editor/texteditor/editor-notices.ts`, no plugin API. The toast and its `pluginToastGate` question are gone

## 3. Plugins repository: publishing (D11)

The user sets up the secrets and keys.

- [x] Maven Central token and GPG signing key as secrets (same names as core's)
- [x] Maven publishing in the release workflow, from core's `release.yml` (2026-12-21): `release-plugin.yml` job Publish Maven Central (dry run, refusing duplicate uploads), `recover-maven-release.yml`, `maven-central-state.mjs`; root POM `release` profile with flattened POMs (`flatten-maven-plugin`, ossrh, no repositories) and `requireReleaseDeps` (a dry run only warns). **No next-iteration step** (decided 2026-12-21): an API carries its plugin's version, no `-SNAPSHOT`; the release check below replaces what `-SNAPSHOT` would have guarded
- [x] npm: trusted publisher of `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` on the plugins repo's `release-plugin.yml` (set up by the user); `repository.url` points at the plugins repo; job Publish npm stages with approval, like core
- [x] A plugin release publishes its APIs only when they changed since the plugin's previous tag (`plugin-apis.mjs --changed`, release commits ignored); APIs first, then the GitHub Release (job order)
- [x] `plugin-version.mjs` knows a plugin's APIs (found by `plugin-apis.mjs`: `<queryeer.publish>true</queryeer.publish>` in a pom, a `package.json` that isn't private) and the frontend's pin on its own npm API. A dependent built against an API at its in-repo version is refused until that version is tagged and the API unchanged since (`plugin-apis.mjs --check-pins`, in Create Plugin Release before pushing, and in Release Plugin)
- [x] Releases are rounds (2026-12-21): Create Plugin Release starts one Release Plugin run for all its tags, which publishes every changed API in **one Maven Central deployment** (`release-plan.mjs`), then a GitHub Release per plugin. The engine round costs one Sonatype release instead of three
- [x] Dry run of both publishing paths: Release Plugin by hand with targets `sql-parser payloadbuilder jdbc`, after the switch to 0.28.0: green (2026-12-21)

## 4. Plugins repository: the engines, against the core snapshots

- [x] `jdbc-foundation`, `payloadbuilder-foundation` and the `sql-parser` library into the Maven reactor (`plugins/jdbc/foundation`, `plugins/payloadbuilder/foundation`, `plugins/sql-parser/backend`, artifact ids and packages kept); `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` as workspaces (`plugins/*/api`, 0.28.0)
- [ ] Dialects and catalogs build against them in the repo (Maven `${project.version}`-style versions, npm `0.28.0`). Held back: their CI then needs core's 0.28.0-SNAPSHOT on Central (`snapshot.yml`) and `@queryeer/api` 0.28 on npm
- [x] `plugins/sql-parser`, backend-only (D8); bundles tree-sitter, exports the parser
- [x] `plugins/jdbc` and `plugins/payloadbuilder`: code copied as a plain copy from `d50bda14` (no history, decided 2026-12-20), `plugin.json` with `backend.apiVersion`, `minJavaVersion`, `frontend.apiVersion`, categories, the dependency on `queryengine.sql.parser`. Frontends: `ExternalPlugin` manifests (`kind: "feature"`), `index.ts` entries, CSS injected as text, filesystem and http registered from payloadbuilder's `activate`. Tests that used Queryeer's own code use test doubles; the one that tested Queryeer's password field stays in core
- [x] Core first: the JDBC frontend used `window.appShell` in four places; now `context.dialog` and the new `context.jdbcDrivers.openSharedDriverFolder()` (`d50bda14`)
- [x] The payloadbuilder JDBC catalog inside `plugins/jdbc` (D10): optional dependency, `DependencyExtension.whenDependencyActive` in the backend (`PayloadbuilderJdbcCatalog`), `services.get(PAYLOADBUILDER_SERVICE)` in the frontend
- [ ] The `jdbc` catalog tests move from payloadbuilder's `PayloadbuilderQueryEngineProviderTest` to the jdbc plugin. For now that test runs it through a test dependency on the jdbc plugin
- [x] Build, tests and `package-plugin.mjs` for all three. Test counts as in core (backend: parser 149, jdbc foundation 51, jdbc 131, payloadbuilder 121; frontend: jdbc 165, payloadbuilder 54). `verify-package.mjs` lets an engine bundle its own library, and the jdbc plugin H2 (its schema cache)
- [x] CI workflows (`sql-parser.yml`, `payloadbuilder.yml`, `jdbc.yml`), the release form (10 inputs; GitHub's limit is 25), the `release-plugin.yml` and recovery choices (2026-12-21)
- [ ] Dialects and catalogs: frontend dependencies on the new ids (`queryengine.jdbc`, `queryengine.payloadbuilder`); types from the engine API packages only
- [x] Load all three from `QUERYEER_DEV_PLUGINS` against a core without its engines and run: a JDBC query with a downloaded driver, the JDBC tree, a payloadbuilder query on the filesystem, http and JDBC catalogs, the plan views and Compare Plans; the jdbc plugin with payloadbuilder disabled
- [x] The released dialect and catalog ZIPs (0.27 round) still load on the new core (aliases, ranges): checked by the user 2026-12-21

## 5. Core, removing the engines (before the 0.28.0 library release)

- [x] Remove the engine, foundation and parser Maven modules (and payloadbuilder's and tree-sitter's versions in the parent POM), the `plugins/builtin` dev manifests, the five frontend folders and `core.queryengine.jdbc.filebased`, `packages/jdbc-api` and `packages/payloadbuilder-api`, the test dependencies in `backend-core/pom.xml`
- [x] With the two packages gone: the app's dependencies on them, root `build:api`, the Vite aliases, the ESLint package boundaries and CI's packing of them go too
- [x] The `jdbc-dialect` and `payloadbuilder-catalog` examples are deleted (decided 2026-12-21): the plugins repo's released dialects and catalogs are the examples (`plugins/sqlite`; kafka, elasticsearch, mongodb), and the plugin guide points there
- [x] `BuiltinPluginDiscovery` accepts an empty or missing built-in folder; developer folders reserve only `core.` ids (`BUILTIN_BACKEND_PLUGIN_IDS` is gone), so `QUERYEER_DEV_PLUGINS` can load the engines
- [x] `backend-integration.test.ts` keeps what needs no engine (handshake, ping, status, cancel, an unknown engine); the JDBC tree-action template test left with the engine (ported in the plugins repo)
- [ ] The plugins repo's counterpart of the engine queries `backend-integration.test.ts` ran (payloadbuilder `engine.capabilities` with the `jdbc` and `filesystem` catalogs, queries, cancel)
- [x] `bundled-plugins.json` gains `queryengine.sql.parser`, `queryengine.jdbc` and `queryengine.payloadbuilder`. Until they are in the catalog a local `dist:release` needs `QUERYEER_SKIP_BUNDLED_PLUGINS=true`
- [x] `create-release.yml` input `libraries_only`: no bundling check, and a `Queryeer-Release: libraries-only` trailer on the release commit (not a tag message: `actions/checkout` fetches tags without it); `release.yml` reads it in a `release-kind` job and skips `bundled-plugins`, `build` and `publish`, while `publish-maven-central` and `publish-npm` still run (D2). A `libraries_only` input rehearses it in a dry run
- [x] `create-release.yml` and `release.yml` stop versioning and publishing the moved artifacts (the Maven modules are gone from the reactor; npm only `@queryeer/api`)
- [x] Plugin Manager and bundling need a required dependency present (installed, a developer folder, or bundled): only `core.` ids are Queryeer's own, an engine's old id means its plugin, and plain-id dependencies count too. Before, an id neither installed nor in the catalog counted as core's, so with no engine every dialect showed as installable (found 2026-12-21). A disabled or invalid installed dependency doesn't count ("is disabled"). Reviewed by an unanchored subagent; accepted: malformed catalog dependency entries are skipped here but rejected at runtime, and an old engine id always means its successor here (no plugin can have a `core.` id)
- [x] The previous release for 0.29 is v0.27.0, not the libraries-only v0.28.0 (no GitHub Release, no lock): `generate-changelog.mjs` (`previousDesktopRelease`, so 0.29's notes cover 0.28's commits) and the bundled-plugins lock lookups in `create-release.yml` and `release.yml` skip tags whose commit has the trailer
- [x] Reviewed by an unanchored subagent; fixed: the changelog and lock lookups above, wrong docs (DEVELOPMENT.md npm publishing and recovery, the plugin guide's engine providers and package versioning, the backend README's packaging notes), test descriptions. Accepted: a libraries-only release runs no desktop typecheck/lint/tests in `release.yml` (CI on the tagged commit, and a dry run first)
- [x] Dry run of `release.yml` library-only on `feature/api-0.28` (2026-12-21): all green
- [x] Dry run of `bundle-plugins.mjs` against the live catalog as release.yml runs it (2026-12-21: `QUERYEER_RELEASE_VERSION=0.29.0`, Java 25, the v0.27.0 lock): signed catalog, all ten bundled (the three engines 0.28.0 new; elasticsearch, mysql, postgres, sqlserver, kafka 0.3.0 and mongodb 0.6.0 updated; sqlite 0.2.0 unchanged); `--from` re-checks the staged bundle
- [ ] Core's full checks pass with no engine in the tree
- [ ] Upgrade test: a 0.27 install with connections, catalogs and open files upgrades to the new core with the bundled engines; everything carries over

## 6. Other work for 0.29

- [x] `kuseman/queryeer-desktop#250`: Combobox PageUp/PageDown, and the highlighted option scrolled into view (2026-12-21, uncommitted: `Combobox.tsx`, 3 tests, the `ComboboxProps` comment, §7.7, 0.29.0 notes)
- [ ] `kuseman/queryeer-desktop#251`: shared hook and check-constraint parser for allowed column values. After the move it lands in the jdbc plugin and `jdbc-foundation`, with no core release
- [ ] Plugins, once 0.29 is out (or released against the 0.28.0 libraries, where that's enough):
  - `kuseman/queryeer-desktop-plugins#35`: the shared Button, Select and TextField
  - `kuseman/queryeer-desktop-plugins#36`: MongoDB on core's plan support and compare hook
  - `kuseman/queryeer-desktop-plugins#37`: Postgres `queryPlanCompare`
  - MongoDB: tab accent through `accentColor` instead of its own `qmongo-tab-accent` class, so the explorer shows it too (needs 0.28 API; an issue to file)
  - `kuseman/queryeer-desktop-plugins#26` to `#29`: allowed column values, after `#251`

## 7. Docs

- [x] `DEVELOPMENT-PLUGIN.md` "Upgrading Plugins to 0.29.0" (§20): the engines' ids, an engine can be missing, the catalog's dependency check, the libraries' versions from the plugins repo, plan support for unbound files; stale engine wording in §3.3.2–3.3.4, §7.12.1 and the catalog takeover fixed; §19 and §20 in the contents (2026-12-22)
- [x] `CORE_BOUNDARY.md` (the engines as plugins, what core still knows of them), `PLUGIN_SERVICES_SPEC.md` (step 4 done, open decisions 2 and 3 settled by D3 and D7), `QUERYENGINE_PLUGIN_MIGRATION_PLAN.md` marked superseded (2026-12-22)
- [x] No built-in backend plugins any more: `DEVELOPMENT.md` (the `plugins/builtin` layout and dev manifests, how a development run gets the engines, adding a backend plugin, release staging, safe mode), `BACKEND_PROTOCOL.md` (the `jdbc` catalog, builtins directory and safe mode, discovery, tree action paths), `queryeer-backend/ROADMAP.md`, `SHARED_RUNTIME_PLUGINS.md` (done in section 5: the READMEs, the plugin guide's examples and engine sections, DEVELOPMENT.md's npm publishing) (2026-12-22)
- [ ] Release notes: 0.28.0 libraries only (what changed for plugin authors); 0.29.0 with 0.28's features, the move, what users see (engines as plugins, safe mode). Drafted 2026-12-21 (`release-notes/0.28.0.md`, `0.29.0.md`); re-check the bundled versions in 0.29.0's Changed against the release's summary
- [x] Plugins repo: `specs/v1-milestone.md` (Phases 1 and 4 done for the engines, §6 publishing done, open decisions 3–6 taken), `specs/engine-catalogs.md` (decision 2 reversed, already recorded), `API-GAPS.md` F28 (only the runtime removal left), README (bundling since 0.29; dependents pin the engine libraries with their own properties, not `queryeer.backend.version`) (2026-12-22)

## 8. Release (D2): three Sonatype releases (core 0.28.0, the engine round, core 0.29.0)

1. [x] payloadbuilder release, if needed: not needed (1.19.0 is released)
2. [x] Core Create Release 0.28.0 with `libraries_only`: Maven Central and npm only (2026-12-21)
3. [x] Plugins repo: switch to 0.28.0; release sql-parser, payloadbuilder and jdbc with their APIs, one round (tick all three): released 2026-12-21, one Central deployment (the three libraries, flattened POMs without a parent), `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` 0.28.0 on npm, the catalog lists the three at 0.28.0
   - [ ] Then the dialects and catalogs, against the 0.28.0 APIs (not needed for 0.29.0: their 0.27 ZIPs load on the new core)
   - [x] The switches (2026-12-21): `queryeer.backend.version` 0.28.0-SNAPSHOT to 0.28.0 in the engine poms; `@queryeer/api` `^0.27.0` to `^0.28.0` in the engine frontends and API packages (peer and dev); `link-core-api.mjs` no longer needed
4. [ ] Core Create Release 0.29.0: installers bundling the engines from the catalog, GitHub Release
