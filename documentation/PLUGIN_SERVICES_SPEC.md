# Frontend plugin services (draft, 0.27)

Status: step 1 implemented on `feature/api-0.27.0` (2026-12-07), as below, with these differences:
- **The definitions live in `@queryeer/api`.** `PluginServices` and `serviceKey` are in `plugin/PluginServices`; `JdbcService`/`JDBC_SERVICE` and `PayloadbuilderService`/`PAYLOADBUILDER_SERVICE` are in `queryengine/`. The engine packages re-export them, as they do every other type since 0.24, and the definitions move into the packages with the rest in step 2. The reason: the app builds only against `@queryeer/api`. The two keys are declared with a cast (`"queryengine.jdbc" as ServiceKey<JdbcService>`) rather than `serviceKey()`, so those files import types only.
- **`JdbcService.connections`** came with step 3 (2026-12-14): `list()` (summaries without credentials: `connectionId`, `title`, `dialectId`, `enabled`) and `listDatabases(connectionId)`. No `subscribe`: the catalog panel reads the list when it renders.
- **Steps 2 and 3 as a lint rule, not as workspace packages (2026-12-14).** `eslint/package-boundaries.json` lists the folders that become packages; `queryeer/package-boundary` lets them import only npm packages, `@queryeer/*` and their own package's folders (`with`), and the allowlist of gaps only shrinks. Both are empty now for JDBC (`plugins/core.queryengine.jdbc`) and payloadbuilder (`plugins/core.queryengine.payloadbuilder` with its filesystem, http and JDBC catalog folders); only test-only gaps are left. Closed along the way: `context.tableActions`, `JDBC_SERVICE.connections`, and the flow node types of both engines (removed, see `CORE_FLOW_V2_DIRECTION.md`).
- **The type definitions stay in `@queryeer/api` for now.** `PluginContext` still has the deprecated `jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu` and `payloadbuilderCatalog`, and keeps `jdbcDrivers`, so moving the types into the engine packages would make `@queryeer/api` depend on them. They move when the deprecated members leave the `PluginContext` type (see Deprecation); the packages' re-exports mean plugins' imports don't change.
- **Decisions taken (2026-12-06):** `jdbcDrivers` stays in core (decision 1), and decisions 2 and 3 stand as written.
- **Step 4 done (0.28 and 0.29, [ENGINE_MOVE_SPEC.md](ENGINE_MOVE_SPEC.md)).** The engines are plugins in `kuseman/queryeer-desktop-plugins`: `queryengine.jdbc` (with the payloadbuilder `jdbc` catalog, behind an optional dependency on payloadbuilder), `queryengine.payloadbuilder` (with the filesystem and http catalogs) and `queryengine.sql.parser`, bundled from the catalog. 0.28 moved the types into `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` and took the four deprecated members out of the `PluginContext` type; the API artifacts are published from the plugins repository with their engine's version, not from core (ENGINE_MOVE_SPEC D11). Decisions 2 and 3 were settled there (see below).

## Why

The JDBC and payloadbuilder frontends can't leave core while dialects and catalogs reach them through members of core's `PluginContext`:
- `jdbcDialects`
- `jdbcDrivers`
- `jdbcTreeActions`
- `jdbcTreeContextMenu`
- `payloadbuilderCatalog`

These are `API-GAPS.md` F28 and `specs/v1-milestone.md` Phase 0.4, both in the plugins repository.

The backend already has the pattern this needs: the JDBC plugin registers `JdbcRuntimeService` with `services().register(...)`, and a dialect gets it with `services().require(...)` through its declared dependency. This draft adds the same thing to the frontend.

## API (`@queryeer/api/plugin/PluginServices`)

```ts
/** A typed service id. The type exists only at compile time; at runtime the key is its string. */
// The marker is a function type so keys are invariant: a ServiceKey<A> isn't a ServiceKey<B>. A plain string still
// is one, so `get("id")` compiles and returns unknown: use the declared constants.
export type ServiceKey<T> = string & { readonly __serviceType?: (value: T) => T };
export function serviceKey<T>(id: string): ServiceKey<T>;

export type PluginServices = {
  /**
   * Offers a service to the plugins that depend on this one. `create` runs once per consuming plugin, on its first
   * `get`/`require`, with that plugin's identity, so the provider can tell its consumers apart. When `create` throws,
   * the lookup throws naming the provider, and the next lookup tries again. One provider per key: a second `provide` of
   * the same key throws, naming both plugins. Disposing withdraws it for later lookups. A plugin whose `activate`
   * throws loses the services it provided.
   */
  provide<T>(key: ServiceKey<T>, create: (consumer: PluginIdentity) => T): Disposable;
  /** The service, if a plugin this one depends on (required, or optional and active) provides it; otherwise undefined. */
  get<T>(key: ServiceKey<T>): T | undefined;
  /** Like `get`, but throws with what to check (the dependency in the manifest, and Observability for why it didn't load). */
  require<T>(key: ServiceKey<T>): T;
};

// PluginContext
services: PluginServices;
```

### Rules

- **Only through a dependency.** `get` resolves a key only when its provider is one of the consumer's dependencies: a required one, or an optional one that activated. A plugin that forgets to declare it gets `undefined` in development at once, instead of something that works by accident. This is the frontend version of the backend's rule that only declared dependents see an export (spec §5).
- **Order needs nothing new.** Dependencies already activate first (`planActivation`), so a provider calls `provide` in its `activate` and its dependents find the service in theirs.
- **The key is a string.** A plugin bundles its own copy of the API package, so identity checks (`instanceof`, a `Symbol`) would fail across bundles, as `BackendNotReadyError` did before F30. The key constant lives in the engine's API package: `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` stop being types-only, but what they add is a string constant.
- **Compatibility.** A service only grows within a major version, the same as the API packages (spec §5 rule 4). A breaking change gets a new key, e.g. `queryengine.jdbc.v2`, and the provider can offer both for a while.
- **Per consumer.** `create(consumer)` replaces today's per-plugin context members, such as `jdbcDrivers: createRegistry(pluginId)`.
- **Ownership.** A provider can attribute what a consumer registers through its instance to that consumer. The JDBC and payloadbuilder engines don't yet: their registries weren't attributed when they were context members either.

## The two services

**`@queryeer/jdbc-api`**

```ts
export const JDBC_SERVICE = serviceKey<JdbcService>("queryengine.jdbc");

export type JdbcService = {
  dialects: JdbcDialectRegistry;
  treeActions: JdbcTreeActionRegistry;
  treeContextMenu: JdbcTreeContextMenuRegistry;
  /** For the payloadbuilder JDBC catalog, which reads them from JDBC internals today. */
  connections: {
    list(): readonly JdbcConnectionInfo[];
    subscribe(listener: () => void): Disposable;
    databases(connectionId: string): Promise<readonly string[]>;
  };
};
```

As built (step 3): `connections: { list(): JdbcConnectionSummary[]; listDatabases(connectionId): Promise<string[]> }`; see the status at the top.

**`@queryeer/payloadbuilder-api`**

```ts
export const PAYLOADBUILDER_SERVICE = serviceKey<PayloadbuilderService>("queryengine.payloadbuilder");

export type PayloadbuilderService = {
  catalogs: PayloadbuilderCatalogRegistry;
};
```

## Call sites

**Provider** (`core.queryengine.jdbc/plugin.tsx`):

```ts
context.services.provide(JDBC_SERVICE, (consumer) => ({
  dialects: createJdbcDialectRegistry(),
  treeActions: createJdbcTreeActionRegistry(),
  treeContextMenu: getJdbcTreeContextMenuRegistry(),
  connections: jdbcConnectionsApi
}));
```

**A dialect** (the PostgreSQL plugin; its manifest already depends on `core.queryengine.jdbc`):

```ts
import { JDBC_SERVICE } from "@queryeer/jdbc-api";

const jdbc = context.services.require(JDBC_SERVICE);
disposables.push(jdbc.dialects.registerDialect({ dialectId: "postgres", supportsQueryPlan: true }));
disposables.push(jdbc.treeActions.registerTemplate(...));
disposables.push(context.jdbcDrivers.registerDriver(...)); // stays, see below
```

**A catalog behind an optional dependency** (MongoDB, Elasticsearch, Kafka):

```ts
import { PAYLOADBUILDER_SERVICE } from "@queryeer/payloadbuilder-api";

context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs.registerContribution(...);
```

This replaces `isDependencyActive(PAYLOADBUILDER_PLUGIN_ID)` followed by `context.payloadbuilderCatalog`.

## Deprecation

Decided 2026-12-16: the members leave the type first and the runtime later. The dependency loop that keeps the types in `@queryeer/api` exists only in the type definitions, so removing the members from the type ends it without breaking any installed plugin.

1. **0.27:** the four deprecated members stay. Each delegates to the same registries and is marked `@deprecated` with what to use instead.
2. **The plugin releases after 0.27:** mysql, postgres and sqlserver (`jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu`), and elasticsearch, kafka and mongodb (`payloadbuilderCatalog`) switch to `context.services` and require Queryeer 0.27. Done in the same round as their other 0.27 work, so each plugin gets one release.
3. **The next core release, with step 4** (done in 0.28):
   - The four members are removed from the `PluginContext` type.
   - The JDBC and payloadbuilder types move into `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`; `@queryeer/api` no longer defines them.
   - `PluginHost` still provides the members at runtime, untyped, and logs a deprecation warning naming the plugin when one is used. A plugin built against an older API keeps working; a plugin built against the new API can't use them.
4. **Runtime removal:** a later release, 1.0 at the latest, once the plugins in this repository and the catalog no longer use them.

## Open decisions

1. **`jdbcDrivers` stays in core.**
   - Drivers are process-wide and owned by the main process. Their approvals are recorded against the registering plugin (`ownerPluginId`).
   - If the JDBC plugin registered drivers for its dialects, it would need a way to act as another plugin. That weakens the trust rule from F27.
   - The spec already keeps the driver methods on `appShell` in core. This keeps the registration there too, as `symbolActions` and `whenExpressions` are kept.
   - Proposed: keep `context.jdbcDrivers` as it is, and drop it from F28's list.
2. **Plugin ids at the move.**
   - Dialects depend on the frontend id `core.queryengine.jdbc`, while `plugin.json` uses the backend id `queryengine.jdbc`.
   - When the JDBC plugin moves, its frontend could keep `core.queryengine.jdbc`. That's the least churn, but the name is wrong once it's no longer core.
   - Or core resolves the old ids as aliases of the moved plugin for one release.
   - Not needed for 0.27: services are found by key, not by plugin id. Only the dependency check needs to resolve the provider.
   - **Decided 2026-12-20 (ENGINE_MOVE_SPEC D3):** the frontend ids moved to the backend ids, `queryengine.jdbc` and `queryengine.payloadbuilder`. The old ids (`core.queryengine.jdbc`, `core.queryengine.payloadbuilder`, and `.payloadbuilder.jdbc`, `.filesystem`, `.http`) resolve to them through the 0.x series, in the dependency check, `isDependencyActive` and `services` visibility (`MOVED_PLUGIN_IDS`). Settings module ids such as `core.queryengine.jdbc` didn't change.
3. **Core's own consumers.** Several core files reach into JDBC directly: `ExplorerView`, `query-plan/supported-dialects` (done: `queryEngines.registerQueryPlanSupport`), `sql-completion-language`, `sql-hover-language`, `symbol-action-invoke`, `PluginHost` and `bootstrap` (done: `commands.createContextScope`). They aren't plugins with a context, so they don't use services. Step 2 turns each around into a core extension point that the JDBC plugin registers with (for example query plan support per engine instead of per JDBC dialect). Each one is recorded in `API-GAPS.md`.
   - **Done (ENGINE_MOVE_SPEC D7, 2026-12-20):** `ExplorerView` takes a file's colour from the tab header styles (`accentColor`, `layout.listTabHeaderStyles()`); the SQL completion, hover and symbol actions read the engine-neutral `FILE_DATABASE_METADATA_KEY` (`core.queryengine.database`); `PluginHost` provides the deprecated members through the services. No core code imports the engines any more.

## Steps after this

2. `packages/plugin-jdbc` as a workspace package compiled against `@queryeer/api` and `@queryeer/jdbc-api` alone; every import that doesn't compile becomes public, goes away, or is a recorded gap. The type definitions move into `@queryeer/jdbc-api`.
3. `packages/plugin-payloadbuilder` the same way; its catalogs reach the engine only through `PAYLOADBUILDER_SERVICE`, and the JDBC catalog JDBC only through `JDBC_SERVICE`.
4. Later: the move to the plugins repository, with the API artifacts still published from core at first. The deprecated members leave the `PluginContext` type and the engine types move into their packages in the same release (see Deprecation). **Done in 0.28 and 0.29** ([ENGINE_MOVE_SPEC.md](ENGINE_MOVE_SPEC.md)), with one change: the API artifacts moved with their engines and are published from the plugins repository (D11).
