# Developing Queryeer Plugins

Queryeer is an extensible desktop application for data querying and exploration. Plugins can extend both the **frontend** (Electron + React + TypeScript) and the **backend** (Java 25+), or one side alone.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Plugin Manifest (`plugin.json`)](#2-plugin-manifest-pluginjson)
3. [Plugin Lifecycle](#3-plugin-lifecycle)
4. [Frontend-Only Plugins](#4-frontend-only-plugins)
5. [Backend Plugins](#5-backend-plugins)
6. [Full-Stack Plugins](#6-full-stack-plugins)
7. [Contribution Point Reference](#7-contribution-point-reference)
8. [Debugging & Testing](#8-debugging--testing)
9. [Distribution](#9-distribution)
10. [Current Limitations & Known Gaps](#10-current-limitations--known-gaps)
11. [Upgrading Plugins to 0.20.0](#11-upgrading-plugins-to-0200)
12. [Upgrading Plugins to 0.21.0](#12-upgrading-plugins-to-0210)
13. [Upgrading Plugins to 0.22.0](#13-upgrading-plugins-to-0220)
14. [Upgrading Plugins to 0.23.0](#14-upgrading-plugins-to-0230)
15. [Upgrading Plugins to 0.24.0](#15-upgrading-plugins-to-0240)
16. [Upgrading Plugins to 0.25.0](#16-upgrading-plugins-to-0250)
17. [Upgrading Plugins to 0.26.0](#17-upgrading-plugins-to-0260)
18. [Upgrading Plugins to 0.27.0](#18-upgrading-plugins-to-0270)
19. [Upgrading Plugins to 0.28.0](#19-upgrading-plugins-to-0280)
20. [Upgrading Plugins to 0.29.0](#20-upgrading-plugins-to-0290)

---

## 1. Architecture Overview

Queryeer runs in three co-operating processes:

```
┌────────────────────────────────────────────────────┐
│                   Electron Main                    │
│  • Discovers external plugins from filesystem      │
│  • Scans userData/plugins for plugin.json          │
│  • Manages application lifecycle, windows, menus   │
└────────────┬───────────────────────────┬───────────┘
             │ IPC (contextBridge)       │ Stdio (NDJSON)
    ┌────────▼──────────┐     ┌──────────▼──────────┐
    │   Renderer (Vite) │     │  Java Backend (JVM) │
    │                   │     │                     │
    │  • @queryeer/api  │     │  • backend-api      │
    │  • PluginContext  │     │  • BackendPlugin     │
    │  • Internal +     │     │  • Classloader       │
    │    external       │     │    isolation         │
    │    plugins via    │     │  • JDBC,             │
    │    dynamic import │     │    Payloadbuilder    │
    └───────────────────┘     └─────────────────────┘
```

| Layer | Technology | Plugin Interface |
|-------|-----------|-----------------|
| Renderer | TypeScript, React 18 | `Plugin` (`@queryeer/api`) |
| Backend | Java 25+, Maven | `BackendPlugin` (`backend-api`) |
| IPC | NDJSON over stdio | Contract types in `@queryeer/api` / `backend-contract` |

### The `@queryeer/api` Package

Frontend plugins depend on the [`@queryeer/api`](https://www.npmjs.com/package/@queryeer/api) TypeScript package, which provides all contract types:

```json
{
  "devDependencies": {
    "@queryeer/api": "^0.29.0"
  }
}
```

Build against the minor version you target: `^0.<minor>.0` for Queryeer 0.<minor>.x (for 0.x versions npm's `^` stays within that minor version). The manifest's `frontend.apiVersion` and `backend.apiVersion` are different: they say which Queryeer versions the plugin runs on, and Queryeer skips a half outside its range. Use `>=0.<minor>.0 <1.0.0` there, so the plugin keeps loading on later minor versions; `^0.<minor>.0` would skip it on the next one. The snippets in this guide and the example plugins are updated to the new version as part of each release.

The API package exports types for:
- Plugin core: `Plugin`, `PluginContext`, `PluginManifest`, `PluginModule`, and for external plugins `ExternalPlugin`, `ExternalPluginModule`, `ExternalPluginManifest`
- All extension points: editors, layouts, menus, commands, keybindings, tooltips, settings, context menus, outline providers, quick commands, etc.
- All files, query engine, and workspace contracts
- Backend protocol types (envelope, gateway, methods)

---

## 2. Plugin Manifest (`plugin.json`)

Every plugin **must** have a `plugin.json` file at its root. The schema is versioned and validated:

```json
{
  "schemaVersion": 1,
  "id": "my.plugin.id",
  "name": "My Plugin",
  "version": "1.0.0",
  "description": "What my plugin does",
  "dependencies": ["other.plugin.id"],
  "providesCapabilities": ["my.capability"],
  "requiredCapabilities": ["core.capability"],
  "backend": {
    "entrypointClass": "com.example.MyBackendPlugin",
    "classpath": {
      "root": ".",
      "include": ["target/classes", "@target/queryeer-plugin-deps.txt"]
    },
    "apiVersion": ">=0.29.0 <1.0.0"
  },
  "frontend": {
    "entryModule": "./module.js",
    "moduleFormat": "esm",
    "apiVersion": ">=0.29.0 <1.0.0"
  },
  "packaging": {
    "layout": {
      "jarsDir": ".",
      "typescriptDir": "."
    }
  }
}
```

Backend plugins may use `backend.factoryClass` instead of `backend.entrypointClass`. The factory form is recommended when construction needs host services. When `backend.classpath` is present, both `root` and at least one `include` pattern are required; this matches backend manifest validation. `runtime.shared` declares what a plugin needs from the backend's shared layer, where JDBC drivers live: package prefixes that load parent-first from it, and native libraries in `libNative` to preload, e.g. a driver's authentication DLL (`queryeer-backend/SHARED_RUNTIME_PLUGINS.md`). Since 0.24 it applies to installed plugins as well as built-in ones; the SQL Server plugin uses it.

Since 0.24 the compatibility fields are checked when plugins are discovered, and a half that doesn't fit is skipped with the reason, in a notification and in Observability:
- `frontend.apiVersion` is a range on Queryeer's version, in npm syntax as for `dependencies` (e.g. `">=0.24.0 <1.0.0"`). Only a release build enforces it: a development run or a locally packaged app reports the last release's version, so it only warns.
- `backend.apiVersion` (since 0.26) is the same range for the backend, checked by the backend against its own version. Only a release enforces it: a development build (`-SNAPSHOT`) only warns, in the backend log. Queryeer 0.25 and older ignore it.
- `backend.minJavaVersion` is the lowest Java feature version the backend needs (e.g. `"25"`), compared with the Java Queryeer's backend runs on.
- Each half is checked on its own: declare ranges that agree, such as the two `apiVersion`s and the range on `queryengine.jdbc`, so both halves load or neither does.
- The Plugin Manager and the release's bundling read the same fields from the plugin catalog, so neither offers a version this Queryeer would skip.

| Property | Required | Description |
|----------|----------|-------------|
| `schemaVersion` | **yes** | Must be `1` |
| `id` | **yes** | Unique plugin identifier (reverse-domain recommended) |
| `name` | **yes** | Human-readable name |
| `version` | **yes** | SemVer string |
| `description` | no | Brief description |
| `categories` | no | What kind of plugin it is, the main kind first: `queryengine`, `jdbc-dialect`, `payloadbuilder-catalog`, `output`, `editor`, `tool`, `theme`. The Plugin Manager and the About dialog group plugins by the first; one without is listed under Other (0.25; earlier versions ignore it) |
| `dependencies` | no | Plugins this plugin depends on: plugin IDs, or `{ "id": ..., "version": ... }` with a SemVer range (see 3.3) |
| `providesCapabilities` | no | Capabilities this plugin provides to others |
| `requiredCapabilities` | no | Capabilities this plugin needs from others |
| `backend` | see note | Backend target configuration (required if plugin has a Java side) |
| `frontend` | see note | Frontend target configuration (required if plugin has a TypeScript side) |
| `packaging` | no | Directory layout hints for the plugin directory structure |

> **Note:** At least one of `backend` or `frontend` must be present.

---

## 3. Plugin Lifecycle

```
Discovery → Manifest Validation → Dependency Resolution →
Capability Validation → Topological Sort → Activation
```

### 3.1 Discovery

**Frontend (renderer process):**
- Internal plugins are discovered via Vite's `import.meta.glob("./*/module.ts", { eager: true })` at build time.
- External plugins are discovered by the **Electron main process**, which scans the per-user managed plugins directory for plugin directories and `.zip` archives containing `plugin.json` with a `frontend.entryModule`.
- The renderer fetches external manifests via IPC (`window.appShell.getExternalFrontendPlugins()`), merges them with internal manifests, and loads external modules dynamically via `import()`.

**Backend (JVM process):**
- Always loads builtin plugins first, then scans the per-user managed plugins directory for external plugin directories and `.zip` archives containing `plugin.json`.
- Loads the manifest, resolves the backend entrypoint class, and creates an isolated `URLClassLoader` for the plugin's classpath.

### 3.2 Validation

Manifests are validated for required fields, duplicate IDs, and schema version. Builtin plugins take priority; external plugins with IDs that collide with builtin/internal plugins are rejected.

### 3.3 Dependency Resolution

Plugins are activated in dependency order using a topological sort (Kahn's algorithm). Dependencies are resolved by plugin ID. The plugins in a cycle of required dependencies are skipped.

**Backend version ranges.** A dependency can name the versions it works with, as an npm-style SemVer range:

```json
"dependencies": [{ "id": "queryengine.jdbc", "version": "^0.20.0" }]
```

- Supported: `1.2.3`, `=`, `>`, `>=`, `<`, `<=`, `^`, `~`, wildcards (`1.x`, `*`), partial versions (`1.2`), hyphen ranges (`1.2.3 - 2.0.0`), comparators joined by spaces (and) and `||` (or).
- **Built-in plugins report the Queryeer backend version**, not the `version` in their manifest, so a range on a built-in such as `queryengine.jdbc` targets a Queryeer release. A development build (`0.20.0-SNAPSHOT`) counts as the release it becomes.
- **A development build doesn't enforce ranges.** When the dependency's version is a development build (it ends with `-SNAPSHOT`) and the range doesn't match, the plugin still loads, with a warning in the log and in its runtime status. Built-in plugins report `-SNAPSHOT` only when Queryeer runs from source, so a plugin built for the last release keeps loading while core works toward the next one, and the warning names the ranges to update. A released Queryeer enforces ranges on built-in plugins. The same applies to an external plugin installed as a `-SNAPSHOT` build: plugins that depend on it load with a warning. Only the range is relaxed: a missing dependency still skips the plugin.
- Other prereleases follow npm: `1.2.0-beta.1` satisfies a range only when the range names a prerelease of `1.2.0`.
- A plain ID accepts any version. An invalid range rejects the manifest.

**Skipped plugins.** The backend skips, with a reason shown in the runtime status, a plugin whose dependency is missing (`Missing dependency: <id>`), out of range (`Needs <id> <range>, but <version> is installed`) or itself skipped (`Dependency <id> was skipped`), and one whose required capability is only provided by skipped plugins. Version ranges are backend-only. The frontend resolves a plugin's dependencies from the `manifest` in its TypeScript plugin object, with the same skipping rules (§3.3.3).

**Optional dependencies.** A plugin that adds to another plugin when it is there, and works without it, marks the dependency optional:

```json
"dependencies": [
  { "id": "queryengine.payloadbuilder", "version": ">=0.21.0 <1.0.0", "optional": true }
]
```

- **In use** when the plugin is loaded, isn't skipped, and its version is in range: it activates first, and its exports and services are visible, as for a required dependency.
- **Not in use** otherwise. The plugin still loads, but it doesn't see the dependency's exports. A dependency that is loaded but out of range is listed as a warning in the runtime status ("Optional dependency … not used"). As for required dependencies, a development build (`-SNAPSHOT`) doesn't enforce the range.
- **Use it through one line.** Put the code that uses the dependency in a `DependencyExtension`, and start it with `DependencyExtension.whenDependencyActive(context, id, className, state)`, which loads the class by name only when the dependency is in use (§3.3.2).
- An optional dependency never skips a plugin, also not in a cycle. When an optional dependency would close a dependency cycle (or names the plugin itself), the plugins in that cycle don't use their optional dependencies on each other, with a warning ("Optional dependency … not used: it would close a dependency cycle"). A cycle of required dependencies skips its plugins, as before.
- `optional`, `isDependencyActive` and `DependencyExtension` need Queryeer 0.21 or later: declare a range on a built-in plugin that excludes older versions.

### 3.3.1 Sharing Classes Between Backend Plugins

Each backend plugin has its own class loader. A plugin offers classes to others by exporting packages, and a plugin sees them only through a declared dependency:

```json
"backend": {
  "entrypointClass": "com.example.api.ApiPlugin",
  "exports": ["com.example.api."]
}
```

A plugin's class loader looks for a class in this order:

1. The JVM and Queryeer's API (`java.`, `com.queryeer.backend.api.`, `com.queryeer.backend.contract.`, …), from the parent.
2. Packages exported by a **direct** dependency (a required one, or an optional one in use), from that dependency's own jars. There is one copy of each exported class, so a service registered with `context.services()` by the exporter is found by its dependents. An export is not passed on: a plugin that needs another plugin's exports depends on it directly.
3. The plugin's own jars (`lib/`).
4. The shared parent: `libShared`, where Queryeer's driver service installs JDBC drivers.

Rules:

- **Compile against an exported API with `provided` scope and do not bundle it.** A bundled copy is ignored for the exported packages, but it wastes space and hides a missing dependency.
- **Declare the dependency.** Without it, the exported classes are not visible, and the error names the plugin to depend on: `com.example.api.Api: plugin com.example.api exports it, but my.plugin does not declare a dependency on com.example.api`.
- **Exports are package prefixes** of at least two parts ending in `.`, outside the JVM's and Queryeer's API packages. A plugin can only serve classes from its own jars.
- **Keep third-party types out of an exported API** where you can: a dependent that needs them must get them from the exporter too, which means exporting the library as well.
- **Mark an API library's implementation dependencies `<optional>true</optional>`** in its own POM. Maven has no "internal" scope; an optional dependency is the closest: dependents do not inherit it, so they cannot compile against its types by accident, while the library itself compiles and tests with it. The plugin that bundles the library declares those dependencies itself. Queryeer's SQL parser does this with tree-sitter:

  ```xml
  <!-- backend-lib-queryengine-sql-parser: tree-sitter is its implementation, not part of its API -->
  <dependency>
      <groupId>io.github.bonede</groupId>
      <artifactId>tree-sitter</artifactId>
      <version>${tree-sitter.version}</version>
      <optional>true</optional>
  </dependency>
  ```

  So a dialect that depends on `backend-lib-queryengine-sql-parser` with `provided` scope gets only the parser's own classes on its compile classpath; `queryengine.sql.parser` bundles tree-sitter. A dialect whose tests run the parser adds tree-sitter with `test` scope.

The JDBC engine plugin (`queryengine.jdbc`) exports the JDBC foundation (`com.queryeer.backend.queryengine.jdbc.`). The SQL parser plugin `queryengine.sql.parser` exports the SQL parser (`com.queryeer.backend.queryengine.sql.parser.`); its API takes SQL text, not parse trees, and tree-sitter, which it uses inside, is not exported. A JDBC dialect depends on `queryengine.jdbc`, and also on `queryengine.sql.parser` if it uses the parser:

```json
"dependencies": [{ "id": "queryengine.jdbc", "version": ">=0.21.0 <1.0.0" }, { "id": "queryengine.sql.parser", "version": ">=0.21.0 <1.0.0" }]
```

In 0.20 `queryengine.jdbc` also exported the parser; since 0.21 it depends on `queryengine.sql.parser` like any other plugin, and exports are not passed on.

### 3.3.2 Code That Uses an Optional Dependency

When an optional dependency isn't in use, its classes don't exist for your plugin. Code that uses them must run only when it is in use, and must not be reachable in ways the JVM resolves early: a class of yours that extends or implements a dependency type fails to load, and a method that passes your own class where a dependency type is expected can fail when the JVM verifies it, even if that code never runs. Errors like these appear only for users without the dependency, never in your tests, where it is on the classpath.

The safe way is to keep that code in a class that nothing else in the plugin refers to, and have Queryeer load it by name. `DependencyExtension.whenDependencyActive` does that in one line, through your plugin's class loader, only when the dependency is in use:

```java
public final class MongoBackendPlugin implements BackendPlugin
{
    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor) throws Exception
    {
        MongoConnections connections = ...; // the plugin's own features
        // The only line about payloadbuilder: no import of its types, no reference to the extension class
        DependencyExtension.whenDependencyActive(context, "queryengine.payloadbuilder", "com.example.mongo.MongoPayloadbuilderCatalog", connections);
    }
}

// The only class that uses payloadbuilder types (with the classes only it uses)
final class MongoPayloadbuilderCatalog implements DependencyExtension<MongoConnections>
{
    @Override
    public void activate(BackendPluginContext context, MongoConnections connections)
    {
        context.services()
                .require(PayloadbuilderCatalogProviderRegistry.class)
                .registerContributor(new MongoCatalogProvider(connections));
    }
}
```

- The extension needs a no-argument constructor (it may be package-private). A nested class is named by its binary name (`com.example.Outer$Extension`) and must be `static`.
- It gets the last argument, `state`, as is: hand it what it needs from the plugin's activation. To undo its registrations in the plugin's `deactivate`, keep what to undo in `state`. `whenDependencyActive` returns whether the extension ran.
- **A failing extension doesn't fail the plugin** (since 0.22). `whenDependencyActive` logs the failure with `context.logger()` and returns false, and the plugin activates without the extension. The plugin's status in Observability then reads "Activated, with an error: …" (as for any error a plugin logs while activating). That covers an exception from the extension's constructor or `activate` (e.g. a registry that refuses it), and an extension that uses classes the plugin can't see: the dependency doesn't export their package, or is a version without them; they come from a plugin that isn't a dependency of yours; or the plugin bundles its own copy. The log names the class and what to check. In 0.21 these were thrown, so a plugin that supports 0.21 still catches them.
- What the extension's `activate` registered before it threw stays registered, and the plugin's `deactivate` runs as usual. Register last, or undo what you registered before rethrowing.
- A mistake in the plugin itself is thrown as `IllegalArgumentException`: a missing class, a class that isn't a `DependencyExtension`, or one that can't be created (abstract, or without a no-argument constructor). It fails every time, so the plugin's first test finds it.
- In a plugin's tests, a mocked context with `isDependencyActive` stubbed to true runs the extension; it is a static method, so there is nothing else to stub.

**What to avoid.** Each of these puts the dependency's types where the JVM may resolve them whether it is in use or not:

```java
// ✗ Implementing a dependency interface in a class that always loads: the class fails to load
public final class MongoBackendPlugin implements BackendPlugin, PayloadbuilderCatalogProviderContributor

// ✗ Passing your own class as a dependency type in a class that always loads, even inside the check: when the
//   JVM verifies the method, it may load PayloadbuilderCatalogProviderContributor to check that it can be
if (context.isDependencyActive("queryengine.payloadbuilder"))
{
    registry.registerContributor(new MongoCatalogProvider(connections));
}

// ✗ Fields and method signatures of dependency types: fine for the JVM until something reflects over the class
//   (Mockito, Jackson, a DI container), or a method body needs the verifier to check the type
private PayloadbuilderCatalogProviderRegistry registry;
```

Checking `isDependencyActive` and calling a class of your own that alone uses the dependency also works, as long as nothing else refers to that class; `whenDependencyActive` makes that the only way.

**Test without the dependency.** Activate the plugin with a context whose `isDependencyActive` returns false and check the plugin's own features still work. To catch the problems above, run that test with the dependency's jar off the test classpath, or load the plugin through a class loader that hides its packages.

**A broken plugin affects only itself.** A plugin whose classes fail to load, or whose `activate` throws (also a `NoClassDefFoundError`), is marked failed with the reason in Observability, and the other plugins activate as usual. An error thrown later, from a query, fails that query.

**One plugin, or a plugin and a bridge.** A feature that joins two plugins can live in either of them, behind an optional dependency as above, or in a third plugin that requires both (a bridge). For users, an optional dependency means one plugin to install: installing it brings the feature whenever the other plugin is there. A bridge is a second plugin to install, but leaves both plugins free of the other's code. Until 0.28 Queryeer's built-in engines used a bridge (`queryengine.payloadbuilder.jdbc` joined `queryengine.jdbc` and `queryengine.payloadbuilder`), which cost users nothing since they shipped together; since 0.29 the JDBC engine plugin holds its payloadbuilder catalog itself, behind an optional dependency on `queryengine.payloadbuilder`, as the MongoDB plugin does. A plugin you distribute should prefer an optional dependency.

### 3.3.3 Frontend Dependencies

The frontend half of a plugin declares its dependencies on other frontend plugins in its TypeScript manifest, as plugin ids (required) or, since 0.21, `{ id, optional: true }`:

```ts
manifest: {
  kind: "feature",
  dependencies: ["core.settings", { id: "queryengine.payloadbuilder", optional: true }]
}
```

- Plugins activate after their dependencies (required, and optional ones in use).
- **One plugin never stops the others** (since 0.21). A plugin is skipped when a required dependency is missing, skipped or fails to activate, when its required dependencies form a cycle, when a dependency entry is invalid, or when no remaining plugin provides a capability it requires. A plugin whose `activate` throws is marked failed, and its `deactivate` is called; what it registered and doesn't undo there stays registered. Each skipped or failed plugin gets an error notification at startup and is listed in Observability → Plugins (filter **Problems**), with the reason. Before 0.21, any of these stopped the app from starting.
- **Inspecting a plugin at runtime.** Observability (Tools → Observability, or click the backend status in the status bar) shows one row per plugin id, with its frontend and backend state, activation time, dependencies, dependents, capabilities, and every command, keybinding, menu item, editor, view, panel, status item, toolbar action, welcome page, settings module, filesystem and query engine it registered. Use **Copy report** to attach plugin states and problems to a bug report.
- **Optional dependencies** are used when the plugin is there and activates. One that would close a dependency cycle is not used, with a warning in Observability. Check `context.isDependencyActive(id)` before using what it contributes:

```ts
activate(context) {
  // ... the plugin's own features ...
  if (context.isDependencyActive("queryengine.payloadbuilder")) {
    registerMongoCatalogPanel(context);
  }
}
```

The frontend has no class loading to guard: the check is all it takes. `isDependencyActive` is true for a required or optional dependency that activated before the plugin, and false for any other id.

- **Needs Queryeer 0.21.** A 0.20 host doesn't understand `{ id, optional }` entries and fails to start with them. A plugin that uses them, or `isDependencyActive`, must not load on 0.20: give a built-in dependency in `plugin.json` a range that starts at 0.21, e.g. `{ "id": "queryengine.payloadbuilder", "version": ">=0.21.0 <1.0.0", "optional": true }`, which the backend checks before the frontend loads.
- Frontend entries have no `version`; one is ignored. Ranges belong in `plugin.json`.
- Capabilities (`providesCapabilities`, `requiredCapabilities`) don't affect the order. A plugin is skipped when no plugin provides a capability it requires, or when every provider failed before it; if a provider fails after it activated, it stays active.
- A plugin whose `activate` throws gets its `deactivate` called, so it can undo what it registered.

### 3.3.4 Services Between Frontend Plugins (since 0.27)

A frontend plugin offers an API to the plugins that depend on it through `context.services`, as a backend plugin does with `context.services()` (§3.3.1). The JDBC and payloadbuilder engines offer theirs this way:

| Key | Package | Service | Provided by |
|-----|---------|---------|-------------|
| `JDBC_SERVICE` | `@queryeer/jdbc-api` | `JdbcService`: `dialects`, `treeActions`, `treeContextMenu`, `connections` | `queryengine.jdbc` (before 0.29 the built-in `core.queryengine.jdbc`) |
| `PAYLOADBUILDER_SERVICE` | `@queryeer/payloadbuilder-api` | `PayloadbuilderService`: `catalogs` | `queryengine.payloadbuilder` (before 0.29 the built-in `core.queryengine.payloadbuilder`) |

```ts
import { JDBC_SERVICE } from "@queryeer/jdbc-api";
import { PAYLOADBUILDER_SERVICE } from "@queryeer/payloadbuilder-api";

activate(context) {
  // A required dependency: queryengine.jdbc in the manifest's dependencies
  const jdbc = context.services.require(JDBC_SERVICE);
  disposables.push(jdbc.dialects.registerDialect({ dialectId: "example", supportsQueryPlan: true }));

  // An optional one: undefined when payloadbuilder isn't there
  const payloadbuilder = context.services.get(PAYLOADBUILDER_SERVICE);
  if (payloadbuilder) {
    disposables.push(payloadbuilder.catalogs.registerContribution(exampleCatalog));
  }
}
```

- **Only through a dependency.** `get` and `require` find a service only when its provider is one of the plugin's dependencies: a required one, or an optional one that activated. A plugin that forgets to declare it gets `undefined` from `get`, and `require` throws with what to check.
- **Offering one.** `provide(key, create)` in `activate`, which runs before the dependents' `activate`. `create(consumer)` runs once per plugin that looks the service up, with that plugin's identity, so the provider can attribute what each one registers. One plugin per key: a second `provide` throws. Disposing the registration withdraws the service from later lookups.
- **Keys are strings.** Declare one with `serviceKey<T>(id)` from `@queryeer/api/plugin/PluginServices`, in the package your dependents compile against. Each plugin bundles its own copy of that package, so the key is compared by its string, not by object identity. Keep a service compatible within a major version; for a breaking change offer a new key, e.g. `example.service.v2`.
- **Tests:** a context built by hand needs `services`; a stub whose `get` and `require` return your fake service is enough.

### 3.4 Activation

Each plugin's `activate(context)` method is called in dependency order. The `PluginContext` provides all registries (commands, layout, files, etc.). Plugins register their contributions during activation.

---

## 4. Frontend-Only Plugins

### 4.1 Prerequisites

- Node.js 22+ to build the plugin (24 matches the Queryeer toolchain)
- TypeScript 5.x
- `@queryeer/api` as a dependency

### 4.2 Project Structure

```
my-frontend-plugin/
├── plugin.json          # Manifest
├── module.ts            # PluginModule entry point
├── plugin.tsx           # Plugin implementation (activate)
├── MyComponent.tsx      # React components
└── my-styles.css        # Styles (imported by module.ts)
```

### 4.3 `plugin.json`

```json
{
  "schemaVersion": 1,
  "id": "my.frontend.plugin",
  "name": "My Frontend Plugin",
  "version": "0.1.0",
  "frontend": {
    "entryModule": "./dist/module.js"
  }
}
```

### 4.4 `module.ts`

Every frontend plugin **must** export a named `const pluginModule: ExternalPluginModule`:

```typescript
import type { ExternalPluginModule } from "@queryeer/api/plugin/PluginModule";
import { myPlugin } from "./plugin";
import "./my-styles.css";

export const pluginModule: ExternalPluginModule = {
  manifest: myPlugin.manifest,
  plugin: myPlugin
};
```

### 4.5 `plugin.tsx` — The Plugin Implementation

```typescript
import type { ExternalPlugin } from "@queryeer/api/plugin/PluginModule";

export const myPlugin: ExternalPlugin = {
  manifest: {
    kind: "feature"
  },
  activate: (context) => {
    // Register contributions using context.* registries
    // See Section 7 for the full list of available registries
  }
};
```

The `manifest` inside the plugin object is an `ExternalPluginManifest`: `kind`, and the frontend `dependencies`, `providesCapabilities` and `requiredCapabilities`. The `kind` field distinguishes `"core"` (system-level) from `"feature"` (extension-level). External plugins should use `"feature"`.

The plugin's identity, `id`, `name`, `version` and `description`, is declared once, in `plugin.json`, and the host fills it into the manifest before activating the plugin. `ExternalPluginManifest` has no such fields. A plugin built for 0.19 still sets them in its frontend manifest; it loads, the values are ignored, and the console warns about any that differ from `plugin.json`. That includes the id: a plugin whose frontend id differs is now loaded under `plugin.json`'s id, so code in it that hard-codes the other id (metadata keys, `when` expressions) no longer matches. The frontend `dependencies` are frontend plugin ids such as `core.queryengine.jdbc`, not the backend ids with versions in `plugin.json`, so they stay here.

When the plugin needs its own id, for example as a settings `moduleId` or in `activeFile.metadata.<id>` keys, read it from `context.plugin` (`id`, `name`, `version`, `description`) in `activate` instead of hard-coding it again:

```typescript
activate: (context) => {
  const settingId = `${context.plugin.id}.connections`;
  // ...
}
```

### 4.6 Building

External frontend plugins **must be bundled** into a single self-contained ESM file because they are loaded at runtime via the browser's native module loader (which does not resolve `node_modules`). The recommended tool is [esbuild](https://esbuild.github.io/).

The `package.json` should include esbuild and a build script:

```json
{
  "type": "module",
  "scripts": {
    "build": "esbuild module.ts --bundle --format=esm --jsx=automatic --loader:.ts=ts --loader:.tsx=tsx --loader:.css=text --outfile=dist/plugin.js",
    "package": "npm run build && node -e \"require('fs').cpSync('plugin.json','dist/plugin.json')\"",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@queryeer/api": "^0.29.0",
    "@types/react": "^18.3.0",
    "esbuild": "^0.23.0",
    "react": "^18.3.1",
    "typescript": "^5.5.0"
  }
}
```

| Flag | Purpose |
|------|---------|
| `--bundle` | Inline all dependencies (including React) into a single file |
| `--format=esm` | Output ES module with named exports |
| `--jsx=automatic` | Use automatic JSX runtime (bundled, no external import needed) |
| `--loader:.css=text` | Inline CSS files as strings for runtime injection |

**CSS handling:** CSS is loaded via `import styles from "./styles.css"` with the text loader, then injected into the DOM at plugin activation:

```typescript
const STYLE_ID = "my-plugin-styles";
export function injectStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = styles;
  document.head.appendChild(style);
}
```

Plugin CSS may rely on these stable host theme variables: `--bg-0` through `--bg-3`, `--text-0` through `--text-3`, `--accent`, `--accent-muted`, `--focus-border`, `--border`, `--input-bg`, `--surface-1`, `--surface-overlay-weak`, `--surface-overlay-soft`, `--state-error`, `--state-error-soft`, `--state-warning`, `--success`, `--state-select-bg`, `--state-select-bg-hover`, `--ui-font-size-xs`, `--ui-font-size-sm`, `--ui-font-size-md`, `--ui-font-size-title`, `--font-mono`, and `--editor-font`. Host CSS class names are implementation details and are not a plugin API.

**Buttons, dropdowns and text fields** (since 0.28): use `context.components.Button`, `Select` and `TextField` instead of your own `<button>`, `<select>` and `<input>`, so they look like the rest of Queryeer and follow its themes. The host doesn't style the plain elements, and its class names are not an API, so a plain `<button>` gets the browser's look. Keep your own CSS for layout, e.g. a width; leave colours, borders and padding to the components. Use `"small"` in toolbars and sidebars, `"normal"` in dialogs and forms; one `"primary"` button for what a dialog or form is for, `"danger"` for an action that deletes, `"ghost"` for a toolbar's icon button. See §7.7.

**Build output:** `dist/` will contain a subfolder named after the plugin directory (e.g., `dist/hello-world-panel/`) with `plugin.js` (self-contained bundle) and `plugin.json` (manifest with `entryModule: "./plugin.js"` adjusted for the deployable context). Copy that subfolder to Queryeer's per-user managed plugins directory and it works as-is.

### 4.7 Installation

Copy the plugin folder into Queryeer's per-user managed plugins directory:

```bash
# Windows (PowerShell)
copy-item -Recurse .\dist\hello-world-panel "$env:APPDATA\queryeer-desktop\plugins\hello-world-panel"
```

Plugin directory structure expected by the loader:

```
queryeer-plugins/
├── my-plugin/
│   ├── plugin.json        # Manifest (entryModule: "./dist/plugin.js")
│   └── dist/
│       ├── plugin.js      # Bundled ESM module
│       └── plugin.json    # Manifest copy (optional, for standalone dist/)
```

Plugins can also be packaged as `.zip` archives.

### 4.8 Step-by-Step: Creating and Testing a Frontend Plugin

```bash
# 1. Create plugin directory
mkdir my-plugin && cd my-plugin

# 2. Initialize with esbuild and @queryeer/api
npm init -y
npm install --save-dev @queryeer/api @types/react esbuild react typescript

# 3. Create plugin.json, module.ts, plugin.tsx (see examples in plugins-examples/)
# 4. Create CSS files with injection helpers

# 5. Build
npm run build          # → dist/plugin.js
npm run package        # → dist/ also gets plugin.json

# 6. Deploy
# Copy the entire plugin directory to Queryeer's managed plugins directory
copy-item -Recurse .\dist\ "$env:APPDATA\queryeer-desktop\plugins\my-plugin"

# 7. Launch Queryeer — the plugin is discovered and activated automatically
```

A plugin that extends a query engine also installs that engine's API package (since 0.24; up to 0.27 versioned with `@queryeer/api`, since 0.28 with its engine plugin, published from the plugins repository): `@queryeer/jdbc-api` for JDBC dialects, drivers and tree contributions, `@queryeer/payloadbuilder-api` for payloadbuilder catalogs. Since 0.28 the definitions live in these packages and `@queryeer/api` no longer has them; the JDBC driver types stay in `@queryeer/api` (`context.jdbcDrivers` is Queryeer's), and `@queryeer/jdbc-api` re-exports them.

ZIP archives can also be placed directly in the same managed plugins directory.

---

## 5. Backend Plugins

### 5.1 Prerequisites

- JDK 21+
- Apache Maven 3.9+

### 5.2 Project Structure

```
my-backend-plugin/
├── plugin.json
├── pom.xml
└── src/main/java/com/example/
    └── MyBackendPlugin.java
```

### 5.3 `pom.xml`

Backend plugins depend on `backend-api` (provided scope) and pack their runtime dependencies:

```xml
<dependencies>
    <dependency>
        <groupId>com.queryeer.backend</groupId>
        <artifactId>backend-api</artifactId>
        <version>${queryeer.version}</version>
        <scope>provided</scope>
    </dependency>
    <dependency>
        <groupId>com.queryeer.backend</groupId>
        <artifactId>backend-contract</artifactId>
        <version>${queryeer.version}</version>
        <scope>provided</scope>
    </dependency>
    <!-- Your runtime dependencies -->
    <dependency>
        <groupId>com.example</groupId>
        <artifactId>my-lib</artifactId>
        <version>1.0.0</version>
    </dependency>
</dependencies>
```

Use the `maven-dependency-plugin` to generate a classpath file for the plugin loader:

```xml
<build>
    <plugins>
        <plugin>
            <groupId>org.apache.maven.plugins</groupId>
            <artifactId>maven-dependency-plugin</artifactId>
            <executions>
                <execution>
                    <id>write-queryeer-plugin-deps</id>
                    <phase>generate-resources</phase>
                    <goals>
                        <goal>build-classpath</goal>
                    </goals>
                    <configuration>
                        <includeScope>runtime</includeScope>
                        <outputFile>
                            ${project.build.directory}/queryeer-plugin-deps.txt
                        </outputFile>
                    </configuration>
                </execution>
            </executions>
        </plugin>
    </plugins>
</build>
```

### 5.4 Implementing `BackendPlugin`

```java
package com.example;

import com.queryeer.backend.api.BackendPlugin;
import com.queryeer.backend.api.BackendPluginContext;
import com.queryeer.backend.api.PluginDescriptor;

public final class MyBackendPlugin implements BackendPlugin
{
    @Override
    public void activate(BackendPluginContext context, PluginDescriptor descriptor)
    {
        // A service another plugin registers. require() throws with what to check when it's missing (0.21+);
        // get() returns null instead, for a service the plugin can do without
        SomeService service = context.services().require(SomeService.class);
        context.logger().info("Activated my backend plugin");
    }

    @Override
    public void deactivate()
    {
        // Cleanup resources
    }
}
```

Alternatively, implement `BackendPluginFactory` for more control over instantiation:

```java
package com.example;

import com.queryeer.backend.api.BackendPluginFactory;
import com.queryeer.backend.api.PluginHostServices;

public final class MyPluginFactory implements BackendPluginFactory
{
    @Override
    public BackendPlugin create(PluginHostServices hostServices)
    {
        return new MyBackendPlugin(hostServices);
    }
}
```

### 5.5 `BackendPluginContext` Services

| Service | Accessor | Description |
|---------|----------|-------------|
| `ConfigService` | `context.config()` | Application configuration |
| `QueryEngineRegistry` | `context.queryEngines()` | Register/resolve query engines |
| `FileSessionHandlerRegistry` | `context.fileSessions()` | File session lifecycle |
| `EventBus` | `context.events()` | Publish/subscribe to events |
| `SchedulerService` | `context.scheduler()` | Scheduled task execution |
| `PayloadMapper` | `context.payloadMapper()` | JSON/object mapping |
| `PluginServiceRegistry` | `context.services()` | Cross-plugin service registry |
| `ChangelogRegistry` | `context.changelogs()` | Plugin changelogs |
| `Logger` | `context.logger()` | Plugin-scoped logger |
| `PluginActionRegistry` | `context.actions()` | The plugin's own backend actions, which its frontend calls with `context.backend.invoke` (since 0.23, §5.5.1) |
| `MetadataCacheRegistry` | `context.metadataCache()` | The plugin's metadata cache, which core keeps fresh from the plugin's crawler (since 0.26, §5.5.2) |

#### 5.5.1 Backend actions (since 0.23)

A plugin whose frontend needs its backend outside a query engine, e.g. for its own views, settings or dialogs (list a cluster's topics, test a connection), registers backend actions while it activates:

```java
@Override
public void activate(BackendPluginContext context, PluginDescriptor descriptor)
{
    context.actions()
            .register("topics.list", payload -> Map.of("topics", admin.listTopics(connectionId(payload))));
}
```

and calls them from its frontend:

```ts
const { topics } = await context.backend.invoke<{ topics: string[] }>("topics.list", { connectionId });
```

- **Scope:** actions belong to the plugin that registers them, and `context.backend.invoke` calls only its own plugin's actions, so action names need no plugin prefix. The frontend and backend must share the plugin id, as an external plugin's `plugin.json` gives both. Scoping is a convention, not a security boundary. Actions are removed when the plugin deactivates or fails to activate; registering after that throws.
- **Payload and result:** JSON values, as for `queryEngines.invoke`. Secret references (`{ "secretRef": ... }`) reach the handler unresolved: resolve them with `context.config().materializeSecrets(value)`. When the vault is locked that fails with a closed security session, and `context.backend.invoke` asks the user to unlock it and calls again, unless `{ silent: true }` is passed.
- **Errors:** the promise rejects with an `Error` whose `code` is the backend's error code (`PluginBackendError`): `VALIDATION` when the handler throws `IllegalArgumentException` (with its message), `ACTION_NOT_FOUND` for an unknown action, `TIMEOUT`, or `INTERNAL`. It rejects with `BackendNotReadyError` at once while the backend is starting; since 0.26.0 its code is `BACKEND_NOT_READY`. Check it with `isBackendNotReadyError(error)` from `@queryeer/api/backend`, not `instanceof`: the plugin's bundle has its own copy of the class.
- **Time:** the frontend waits 10 seconds unless `{ timeoutMs }` says otherwise. The action is not cancelled when the wait runs out.
- **Threads:** handlers run on request threads, possibly several at once.
- **Versions:** since 0.23. A plugin whose `apiVersion` also allows older Queryeer versions checks that `context.backend` exists.
- **The backend's state** (since 0.27): `context.backend.getState()` resolves to `"starting"`, `"healthy"` or `"unavailable"`, and `context.backend.onStateChanged(listener)` (returns a `Disposable`) is called when it changes. The backend is shared by every plugin and the query engines, so this is how a view loads again what failed while it restarted:

  ```ts
  let previous: string | undefined;
  const subscription = context.backend.onStateChanged((state) => {
    if (state === "healthy" && previous !== undefined && previous !== "healthy") {
      void reload();
    }
    previous = state;
  });
  ```
- **Versus `queryEngines.invoke`:** use that for calls tied to a query engine and a file (completion, a file's connection). Use backend actions for everything else, so the feature works without being an engine. Over the stdio protocol the request is `plugin.invoke` with `{ pluginId, action, payload }`, answered with `{ "result": <value> }`.
- **Reserved names:** since 0.26 the `metadata.` prefix belongs to core (§5.5.2), and `register` rejects it with `IllegalArgumentException`.

#### 5.5.2 Metadata cache (since 0.26)

A plugin whose source has a structure to browse and complete (databases, collections, fields, indices, topics) gives core a crawler, and core keeps that structure fresh in the background and on disk: on a schedule, with timeouts, backoff, per-level errors, the vault, pause and the Metadata panel (a bottom-panel tab that lists every plugin's cache, with Refresh, Pause and Clear). The plugin reads the cache instead of calling its source for every expand or completion.

**The crawler** crawls one level at a time: the root for an empty path, else the children of a *crawlable* node. A node is `MetadataNode(name, kind, attributes, children, crawlable)`; `kind` and the attributes are the plugin's own vocabulary. Children returned with a node belong to the same level; a crawlable node's children come from a crawl of their own, e.g. a collection's sampled fields.

```java
@Override
public void activate(BackendPluginContext context, PluginDescriptor descriptor)
{
    // Early in activate, before extensions that read it (e.g. a payloadbuilder catalog's state)
    MetadataCache cache = context.metadataCache()
            .register(new MongoCrawler(clients), MetadataCachePolicy.defaults());
}

final class MongoCrawler implements MetadataCrawler
{
    @Override public int formatVersion() { return 1; }                  // raise it when the nodes' shape changes: stored caches are emptied
    @Override public List<String> connectionIds() { return settings.connectionIds(); }
    @Override public String connectionTitle(String id) { return settings.name(id); }
    @Override public String connectionFingerprint(String id) { return sha256(settings.uri(id) + settings.username(id)); }

    @Override
    public List<MetadataNode> crawl(String connectionId, List<String> path) throws Exception
    {
        if (path.isEmpty())
        {
            // The root: databases with their collections; a collection is crawlable, its fields are its own level
            return databases(connectionId).stream()
                    .map(db -> new MetadataNode(db.name(), "database", Map.of(), collections(db), false))
                    .toList();
        }
        return sampleFields(connectionId, path.get(0), path.get(1));   // level [database, collection]
    }
}
```

- **What is refreshed:** each connection's root, on `rootInterval`. Below it only levels in use, at an interval by their usage score: a level gets a score from `cache.recordUsage`, the `metadata.usage` action, or a first expand (`metadata.snapshot` with `crawlIfMissing`); scores halve after a week without use. Reading a snapshot doesn't count, so completion over every collection doesn't make them all hot. A name from a query can be passed as it is: a use is ignored when the cache knows the path isn't a level (a stored node that isn't crawlable, a name missing from a complete crawl of the level that would list it, or before the connection's first root crawl), so a typo isn't crawled and failing. A level below one not crawled yet counts.
- **Did a level's crawl fail:** read the status's `lastCrawl` (`none`, `succeeded`, `failed` with `lastError`, or `vaultLocked`), not `state`: a paused connection or an unhealthy root outranks the level's own outcome there.
- **The policy:** `MetadataCachePolicy.defaults()` crawls the root every 2 minutes, levels every 5 minutes to every day by usage, allows 60 s and 20,000 nodes per crawl and 2 background crawls at once; change what your source needs with the `with...` methods. A crawl the user asked for never waits for the background ones.
- **Crawl threads:** a crawl runs on a core thread whose context class loader is the plugin's, never twice at once for the same level. When it runs past `crawlTimeout` the thread is interrupted and the crawl counts as failed. **Set your client's I/O timeouts shorter than `crawlTimeout`** (MongoDB's `socketTimeoutMS` defaults to never): a crawl that ignores the interrupt marks its connection "not responding", and that connection gets no background crawls until the thread ends.
- **The vault:** a crawl that needs a secret while the vault is locked throws `SecuritySessionClosedException` (as `materializeSecrets` does). In the background that isn't a failure: the level waits until the vault opens. An explicit call lets it through, so the user is asked to unlock.
- **Connections:** `connectionIds()` and `connectionFingerprint()` are read every tick, so keep them cheap and off the network. A connection missing from the list for 10 minutes has its cache deleted. List only the connections you can crawl now: one that needs something that isn't there yet, such as a driver or dialect another plugin registers when it activates after yours, is left out until it is. Listed, its crawls would fail and back off, and the panel would show it failed. A changed fingerprint (e.g. a hash of the endpoint and username) empties the connection's cache, so a changed endpoint never shows the old cluster's collections.
- **Errors and health:** a level that fails keeps its last nodes and backs off on its own; the error is in its status. Two root failures in a row make the connection unhealthy, and only its root is tried until it succeeds.
- **Structure, never data.** The cache is written to disk unencrypted. Store names, kinds, types, counts and sizes; never document values, distinct values or sample messages. Field names can be data too (documents keyed by user id or date): collapse such an object into one node of kind `dynamicKeys` with the key count and value types, without the keys. Values that change all the time (a busy table's row count, a topic's offsets, consumer lag) make every crawl a change: fetch those live.
- **Deactivation:** the cache closes before the plugin's `deactivate` runs, so a crawler may use clients that `deactivate` closes.

**Reading it in the backend:** the `MetadataCache` that `register` returns has `snapshot(connectionId, path, depth)` (the stored level, never crawling), `find(connectionId, MetadataQuery)` (stored nodes by kind and case-insensitive name prefix or exact name, at any depth under a path, e.g. for completion), `status`, `recordUsage`, `refresh(connectionId, path, wait)`, `invalidate`, and `addListener` for changes, e.g. to keep an in-memory index in step. It is safe on any thread, including one that may be interrupted.

**Reading it in the frontend:** `register` also adds the `metadata.*` actions to the plugin's backend actions (§5.5.1); `@queryeer/api/plugin/MetadataCache` has their names (`METADATA_ACTIONS`), payload and result types:

| Action | Payload | Result |
|---|---|---|
| `metadata.snapshot` | `{ connectionId, path?, depth?, crawlIfMissing? }` | `{ nodes, revision, crawledAt, status }`, or `undefined` when never crawled. `crawlIfMissing` crawls a level never crawled, and gives it a usage score: a first expand |
| `metadata.refresh` | `{ connectionId, path?, wait? }` | as `snapshot` with `wait`, else `undefined` at once |
| `metadata.usage` | `{ connectionId, path }` | `undefined` |
| `metadata.status` | `{ connectionId? }` | the levels' `MetadataLevelStatus[]` |
| `metadata.find` | `{ connectionId, under?, kinds?, name?, prefix?, limit? }` | `[{ path, node }]`; `prefix` defaults to true, `limit` to 100 (at most 1,000) |

```ts
import { METADATA_ACTIONS, METADATA_CRAWL_WAIT_MS, type MetadataSnapshot } from "@queryeer/api/plugin/MetadataCache";

// Expanding a collection: crawled the first time, read from the cache after that
const snapshot = await context.backend.invoke<MetadataSnapshot | undefined>(
  METADATA_ACTIONS.snapshot,
  { connectionId, path: [database, collection], crawlIfMissing: true },
  { timeoutMs: METADATA_CRAWL_WAIT_MS }   // a call that may crawl waits longer than invoke's 10 s
);

// Views update when a background crawl changes what they show
const subscription = context.metadataCache.onChanged((event) => {
  if (event.connectionId === connectionId && event.nodesChanged) reload(event.path);
});
```

`onChanged` gets the plugin's own changes, `{ connectionId, path, nodesChanged, revision, status }`, when a crawl starts, finishes or fails and when a connection is cleared, reset, paused or resumed. `nodesChanged` says the stored nodes at and below `path` may have changed.

- **Storage:** `<appDir>/metadata-cache/<pluginId>/`, one H2 file per connection. Uninstalling the plugin in the Plugin Manager deletes the folder. The backend's H2 (2.3.232) loads before a plugin's own copy, so a plugin that needs another H2 version for its own databases can't load it.
- **Requiring 0.26:** declare the range `>=0.26.0 <1.0.0` as both `frontend.apiVersion` and `backend.apiVersion` (§2). Queryeer 0.25 ignores `backend.apiVersion`, so there the backend loads and fails with `NoClassDefFoundError` when it loads its crawler. A plugin that also runs without the cache loads its crawler class only after checking that the context has `metadataCache`, and checks `context.metadataCache` in the frontend.
- **Testing:** the crawler is a plain function from a connection and a path to nodes: test it directly. Code that reads the cache takes a `MetadataCache`, an interface a test fakes. The `metadata-cache` example plugin has a fake crawler whose connections work, fail, time out, need the vault and go away, for trying the Metadata panel.

### 5.6 Building & Packaging

Backend plugins use the Maven `maven-dependency-plugin` to produce a classpath file listing runtime dependencies. The `pom.xml` must include:

```xml
<build>
  <plugins>
    <plugin>
      <groupId>org.apache.maven.plugins</groupId>
      <artifactId>maven-dependency-plugin</artifactId>
      <executions>
        <execution>
          <id>write-queryeer-plugin-deps</id>
          <phase>generate-resources</phase>
          <goals><goal>build-classpath</goal></goals>
          <configuration>
            <includeScope>runtime</includeScope>
            <outputFile>${project.build.directory}/queryeer-plugin-deps.txt</outputFile>
          </configuration>
        </execution>
      </executions>
    </plugin>
  </plugins>
</build>
```

Build:

```bash
cd backend
mvn clean package -DskipTests
```

This produces `target/classes/` (compiled plugin classes) and `target/queryeer-plugin-deps.txt` (classpath). The `plugin.json` references these in the classpath section:

```json
"classpath": {
    "root": "backend",
    "include": ["target/classes", "@target/queryeer-plugin-deps.txt"]
}
```

If the Maven module is not in a `backend/` subdirectory, adjust `root` accordingly.

### 5.7 Classloader Isolation

Each backend plugin runs in its own `URLClassLoader`. The parent classloader handles:
- `java.*`, `javax.*`, `jdk.*`, `sun.*`
- `com.queryeer.backend.api.*`
- `com.queryeer.backend.contract.*`
- Any additional parent-first prefixes contributed by runtime plugins

All other packages use **child-first** resolution, meaning plugin jars take priority over the application classpath.

---

## 6. Full-Stack Plugins

A full-stack plugin provides both a frontend and backend. The `plugin.json` includes both sections:

```json
{
  "schemaVersion": 1,
  "id": "my.fullstack.plugin",
  "name": "My Full-Stack Plugin",
  "version": "0.1.0",
  "backend": {
    "entrypointClass": "com.example.MyBackendPlugin",
    "classpath": { "root": ".", "include": ["target/classes", "@target/queryeer-plugin-deps.txt"] }
  },
  "frontend": {
    "entryModule": "./module.js"
  }
}
```

Backend and frontend communicate via the **NDJSON over stdio** protocol. The backend runtime status (`backend.runtimeStatus` notification) lets the frontend monitor backend plugin health.

Frontend plugins can use `context.editors.getActiveEditor()`, query engines, file sessions, and other services that bridge to the backend.

---

## 7. Contribution Point Reference

All contribution points are accessed through the `PluginContext` object passed to `activate()`.

**Every `register*`, `subscribe` and `on*` method returns a `Disposable`** (since 0.20.0; before, most returned nothing, and the `subscribe` methods, `fileMediator.onActiveFileChanged` and the assistant's `register*Contribution` returned an unsubscribe function). **This breaks plugins built against 0.19 that call that function**: rebuild them against 0.20 and call `dispose()` instead. Keep the `Disposable`s and dispose them in `deactivate`:

```ts
import type { Disposable } from "@queryeer/api/editor/EditorApi";

const disposables: Disposable[] = [];

activate(context) {
  disposables.push(
    context.commands.registerCommand({ id: "my.plugin.run", title: "Run", handler: run }),
    context.settings.subscribe(onSettingsChanged)
  );
}

deactivate() {
  for (const disposable of disposables.splice(0)) disposable.dispose();
}
```

Disposing removes the registration, unless a later registration with the same id replaced it; then the later one stays. A listener stops being called. Disposing twice does nothing. Plugins are only deactivated when the app quits, so the UI isn't required to update when a contribution is removed: a view or toolbar button can stay visible until the next start.

### 7.1 Layout

| Method | Type | Description |
|--------|------|-------------|
| `layout.registerEditor(contribution)` | `LayoutEditorContribution` | Register a file editor |
| `layout.registerView(contribution)` | `LayoutViewContribution` | Register a sidebar view |
| `layout.registerToolbarAction(contribution)` | `LayoutToolbarContribution` | Register a toolbar button |
| `layout.registerStatusItem(contribution)` | `LayoutStatusItemContribution` | Register a status bar item |
| `layout.registerPanel(contribution)` | `LayoutPanelContribution` | Register a bottom panel |
| `layout.registerWelcome(contribution)` | `LayoutWelcomeContribution` | Add to the welcome page, shown while no file is open: an entry in a `section` (since 0.26), or a card |
| `layout.registerTabContextMenu(contribution)` | `TabContextMenuContribution` | Tab right-click menu |
| `layout.registerTabHeaderStyle(contribution)` | `TabHeaderStyleContribution` | Tab header styling |
| `layout.listTabHeaderStyles()` | | Every registered tab header style, e.g. to colour a list of files like their tabs (since 0.28; optional member) |
| `layout.registerTabTitle(contribution)` | `TabTitleContribution` | Custom tab title |
| `layout.setShellDefaults(defaults)` | `LayoutShellDefaults` | Default shell layout |

### 7.2 Editor

| Method | Type | Description |
|--------|------|-------------|
| `editors.getActiveEditor()` | `EditorHandle \| null` | Get active editor handle |
| `editors.onActiveEditorChanged(cb)` | `Disposable` | Subscribe to editor changes |
| `editorLanguages.registerMimeType(mime, languageId)` | `Disposable` | Map a MIME type to a Monaco language |
| `editorLanguages.registerLanguage(definition)` | `Disposable` | Register a new Monaco language (Monarch tokenizer + optional brackets/comments/auto-closing configuration, no validation); map a MIME type to it with `registerMimeType` |
| `editorLanguages.registerCompletionProvider(languageId, provider)` | `Disposable` | Completion items in editors of a language (since 0.22) |
| `editorLanguages.registerHoverProvider(languageId, provider)` | `Disposable` | Hovers in editors of a language (since 0.22) |
| `editorLanguages.registerSignatureHelpProvider(languageId, provider)` | `Disposable` | Parameter hints in editors of a language (since 0.22) |
| `editorLanguages.registerDiagnosticsProvider(languageId, provider)` | `Disposable` | Problems underlined in editors of a language (since 0.22, §7.2.2) |

A plugin whose files don't fit an existing Monaco language (for example MongoDB shell syntax,
which `json` and `javascript` both flag as errors) registers its own language first:

```ts
const language = context.editorLanguages.registerLanguage({
  id: "mongodb",
  aliases: ["MongoDB"],
  monarch: {
    tokenizer: {
      root: [
        [/\/\/.*$/, "comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/\b(db|find|aggregate|sort|limit)\b/, "keyword"],
        [/[{}()[\]]/, "@brackets"]
      ]
    }
  },
  configuration: {
    comments: { lineComment: "//", blockComment: ["/*", "*/"] },
    brackets: [["{", "}"], ["[", "]"], ["(", ")"]],
    autoClosingPairs: [{ open: "{", close: "}" }, { open: "[", close: "]" }, { open: "(", close: ")" }, { open: "\"", close: "\"" }]
  }
});
const mapping = context.editorLanguages.registerMimeType("application/x-mongodb", "mongodb");
// dispose both on deactivate
```

The id must not be a built-in Monaco language (`json`, `sql`, ...); such registrations are ignored
with a warning. Registering an id another plugin already registered throws. Monaco cannot remove a
language, so disposing a registration clears its tokenizer and configuration and frees the id for a
later `registerLanguage` call.

The definition is applied after Monaco loads, so `registerLanguage` returns a `Disposable` even when the
tokenizer is broken (a bad regex, a rule pointing at a missing state). Such errors, and the built-in id
warning above, only appear in the developer console (`[editorLanguages] ...`); check it when a language
doesn't highlight as expected.

#### 7.2.1 Completion, hover and parameter hints (since 0.22)

The providers use the types in `@queryeer/api/editor/EditorApi` (`CompletionProvider`, `HoverProvider`,
`SignatureHelpProvider`), not Monaco's. The `document` they get has `fileId` when it is an open file, so a
provider can ask the plugin's backend, which knows the file's connection and session:

```ts
import { CompletionItemKind, type CompletionProvider } from "@queryeer/api/editor/EditorApi";

const completion: CompletionProvider = {
  triggerCharacters: ["."],
  async provideCompletionItems(document, position, _context, token) {
    if (!document.fileId) {
      return null;
    }
    let names: string[] | undefined;
    try {
      // silent: typing must never open the vault's unlock dialog; it rejects instead
      names = await context.queryEngines.invoke<string[]>({
        engineId: "com.example.mongodb",
        fileId: document.fileId,
        action: "mongodb.collections",
        payload: { text: document.getText(), line: position.lineNumber, column: position.column }
      }, { silent: true });
    }
    catch {
      // A locked vault or a stopped backend: expected while typing, so offer nothing without logging
      return null;
    }
    if (token.isCancellationRequested) {
      return null;
    }
    return {
      suggestions: (names ?? []).map((name) => ({ label: name, kind: CompletionItemKind.Field, insertText: name }))
    };
  }
};
const registration = context.editorLanguages.registerCompletionProvider("mongodb", completion);
// dispose on deactivate
```

- **Ranges.** A completion item without a `range` gets Monaco's default: the word before the cursor, or the
  whole word in replace mode. A `range` must stay on the cursor's line and contain the cursor's start, or Monaco
  drops the item. "Word" follows the language's `wordPattern` (`registerLanguage`'s `configuration`): for
  `$lt` to count as one word, include `$` in it, or typing `$l` and picking `$lt` gives `$$lt`. A hover without
  a `range` is about the word under the mouse.
- **Snippets.** `insertText` is plain text. With `insertTextFormat: "snippet"` it has placeholders, such as
  `find(${1:filter})`.
- **Hover markdown** is not trusted by default. `isTrusted: true` makes `command:` links in it run commands, so
  set it only for text you wrote, never for text with values from a database.
- **Several providers** for one language, from core or other plugins, are merged, as in Monaco.
- **Failures.** A provider that throws, rejects or returns something that can't be shown offers nothing, and
  the error goes to the developer console (`[editorLanguages] ...`). The editor keeps working. Catch what is
  expected while typing, such as a locked vault, as the example does, or the console fills with it.
- **Cancellation.** Check `token.isCancellationRequested` after slow work. Monaco asks again as the user
  types, and drops answers to earlier requests anyway.
- `CompletionItemKind` is a runtime enum in `@queryeer/api`, mapped to Monaco's by name (the numbers differ).
- The language id must be registered when the providers are used, by the plugin (`registerLanguage`) or
  built into Monaco. Providers for a built-in language such as `sql` are merged with core's own.

#### 7.2.2 Diagnostics (since 0.22)

A diagnostics provider finds the problems in a document. They are underlined, with the message on hover:

```ts
import type { Diagnostic, DiagnosticsProvider } from "@queryeer/api/editor/EditorApi";

const diagnostics: DiagnosticsProvider = {
  provideDiagnostics(document) {
    const problems: Diagnostic[] = [];
    for (let lineNumber = 1; lineNumber <= document.lineCount; lineNumber++) {
      const { text } = document.lineAt(lineNumber);
      const column = text.indexOf("$where");
      if (column >= 0) {
        problems.push({
          range: { startLineNumber: lineNumber, startColumn: column + 1, endLineNumber: lineNumber, endColumn: column + 7 },
          message: "$where runs JavaScript on the server for each document",
          severity: "warning",
          source: "mongodb"
        });
      }
    }
    return problems;
  }
};
const registration = context.editorLanguages.registerDiagnosticsProvider("mongodb", diagnostics);
// dispose on deactivate
```

- **When it is asked.** For each document of the language: shortly after it opens (or changes to the
  language), and after each pause in typing (half a second). Not on every keystroke, and not when something
  outside the text changes, such as the file's connection: the next edit asks again.
- **The result replaces** the provider's earlier diagnostics for the document; return `[]` for none. A newer
  request cancels the one before it (`token`), and an answer for text that has since changed is dropped.
- `severity` is `"error"` (the default), `"warning"`, `"info"` or `"hint"`. A hint shows as faint dots, not an
  underline. A diagnostic with an empty `message` isn't shown.
- **Several providers** for one language each keep their own diagnostics. Disposing a registration removes its
  diagnostics; closing a file or changing its language removes them from it.
- **Not only files.** Other editors in the language, such as a value preview, are checked too, without
  `document.fileId`. A provider that needs the file's connection returns `[]` for them.
- **Failures.** A provider that throws or rejects shows no diagnostics for the document, and the error goes to
  the developer console. It is asked after every pause in typing, so catch what is expected, such as a locked
  vault when asking the backend with `queryEngines.invoke(..., { silent: true })`.
- `document.fileId` is the open file, as for completion (§7.2.1).

### 7.3 Files & MIME

| Method | Type | Description |
|--------|------|-------------|
| `files.registerMimeResolver(fn)` | `MimeResolver` | Register MIME type resolver |
| `files.capabilities.registerCapabilities(mime, caps)` | `MimeCapability[]` | Set file capabilities |
| `files.capabilities.registerContentCategory(mime, cat)` | `ContentCategory` | Set content category |
| `files.mimeIcons.registerMimeIcon(contribution)` | `MimeIconContribution` | Register MIME type icon |
| `files.registerEditorResolver(fn)` | `EditorResolver` | Override editor resolution |
| `files.openFile(input)` | `FileOpenInput` | Programmatically open a file |
| `files.listFiles()` | `FileEntity[]` | List open files |
| `files.subscribe(fn)` | `FilesSubscriber` | Subscribe to file changes |

### 7.4 Commands & Keybindings

| Method | Type | Description |
|--------|------|-------------|
| `commands.registerCommand(cmd)` | `CommandHandler` | Register a command |
| `commands.executeCommand(id)` | `Promise<CommandExecutionResult>` | Execute a command |
| `commands.getContext()` | `Readonly<Record<string, unknown>>` | The command context: what when-expressions and enablement see now, e.g. `activeFileId`, `editorFocus`, or `node` while a tree node is selected. Since 0.27 |
| `commands.onContextChanged(listener)` | `Disposable` | Called when the command context changes. Since 0.27 |
| `commands.createContextScope(id)` | `CommandContextScope` | Values the plugin adds to the command context for a selection in its view. Since 0.27, see below |
| `keybindings.registerKeybinding(kb)` | `KeybindingContribution` | Register a keybinding |
| `whenExpressions.registerVariables(vars)` | `Disposable` | Context variables offered by when-expression autocompletion in settings, typically your `activeFile.metadata.<plugin id>.*` keys (`CtxVar`: `name`, `type`, `description`). Listed once per name, with the first registration's description |
| `whenExpressions.registerTemplates(templates)` | `Disposable` | Ready-made expressions offered in the when-expression editor (`WhenExpressionTemplate`: `name`, `when`, `description?`). Listed once per name and expression |

Both only help the user write expressions; they don't change how one evaluates. Disposing releases that call's registrations; an entry another plugin registered too stays listed until that plugin's registration is disposed as well.

**Expression functions** (since 0.24): `expressions.registerNamespace(namespace, functions, metadata?)` returns a `Disposable` and adds `functions` as `fn.<namespace>.<name>`, which when-expressions and the `${…}` of action templates (§7.12.2) can call. Queryeer's own are `fn.sql.literal(value)`, `fn.date.add(value, unit, amount)` and `fn.sqlserver.identifier(name)`, which brackets a name (`[a]]b]` for `a]b`).

- Namespaces and names are JavaScript identifiers. A name already registered, by Queryeer or another plugin, throws, and none of that call's functions are added.
- Expressions run in Queryeer's main process, which gets each function as its source text. A function may use only its arguments and JavaScript's built-ins: not imports, variables or other functions of the plugin. Write an arrow function or a `function` expression: method shorthand (`quote(v) { … }`) and bound functions aren't expressions on their own, so calling one fails with "can't be loaded".
- Disposing removes them. Actions users made from your templates fail to evaluate while your plugin is disabled.

```ts
context.expressions.registerNamespace("example", {
  quote: (value: unknown) => `"${String(value).replace(/"/g, '""')}"`
});
// In a template's query: select * from ${fn.example.quote(node.name)}
```

**A view's selection in the command context** (since 0.27). A plugin with a tree or list makes its selection visible to when-expressions with a context scope, and evaluates its own when-expressions and templates against the command context with `expressions.evaluateWhen` and `expressions.renderTemplate`:

```ts
const selection = context.commands.createContextScope("com.example.tree.selection");
disposables.push(selection);

function onSelect(item: Collection) {
  selection.update({ node: { kind: "collection", name: item.name, connectionId: item.connectionId } });
  selection.activate();
}

// A menu that shows the user's actions whose `when` matches the selected node
const items = actions.filter((action) => context.expressions.evaluateWhen(action.when ?? ""));
const query = await context.expressions.renderTemplate("db.${node.name}.find({})");
```

- A scope adds keys to the context. A key Queryeer sets itself, such as `activeFileId`, `editorFocus` or `hasActiveFile`, keeps Queryeer's value, so use keys of your own (`node`, or one prefixed with your plugin id).
- The scopes of all plugins share one level: of several, the last activated one counts; a lone scope counts once it has values, without being activated. `update` replaces the values and doesn't activate; `dispose` removes them. The id must be unique; prefix it with your plugin id. `createContextScope` throws for an id in use.
- `evaluateWhen(expression, values?)` and `renderTemplate(template, values?)` use the command context with `values` added over it, and can call `fn.*` functions. `evaluateWhen` is synchronous, for menus that decide at once: it blocks briefly, so don't call it in a loop over many items. It is true for a blank expression and false when the expression fails, which is logged once per expression. `renderTemplate` rejects with the reason.
- `commands.getContext().activeFileId` is the focused editor's file. In a command handler, prefer it over `fileMediator.getActiveFileId()`, which can lag while focus moves between editor groups.

### 7.5 Context Menus

| Method | Type | Description |
|--------|------|-------------|
| `contextMenu.registerProvider(p)` | `ContextMenuProvider` | Editor context menu |
| `tableOutputContextMenu.registerProvider(p)` | `TableOutputContextMenuProvider` | Table result context menu |
| `services.require(JDBC_SERVICE).treeContextMenu.registerContribution(c)` | `JdbcTreeContextMenuContribution` | JDBC tree context menu (before 0.27: `jdbcTreeContextMenu`) |
| `components.ContextMenu` | `ComponentType<ContextMenuSurfaceProps>` | Queryeer's context menu for a right-click in your own view (since 0.27) |

For a right-click in your own view, such as a tree, render `context.components.ContextMenu` while the menu is open. It opens at `x` and `y` (the event's `clientX` and `clientY`) and stays inside the window, draws a separator between the groups in `sections`, and calls `onClose` after a selection, on Escape, or on a click outside. A label `"Parent/Child"` puts the item in the submenu "Parent"; write `\/` for a slash in a label. With `loading`, it shows `loadingLabel` instead of the items:

```tsx
const { ContextMenu } = context.components;
const [menu, setMenu] = useState<{ x: number; y: number; item: Item } | null>(null);
// <li onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, item }); }}>
{menu && (
  <ContextMenu
    x={menu.x}
    y={menu.y}
    sections={[[{ id: "open", label: "Open", onSelect: () => open(menu.item) }], [{ id: "drop", label: "Drop…", onSelect: () => drop(menu.item) }]]}
    onClose={() => setMenu(null)}
  />
)}
```

A table result provider's `getItems(context)` receives the selection (`selection`, `cellValuesByRow`), the result set's `columns` and `resultSetIndex`, and the grid's `fileId` plus the file's bound `engineId` when it has one. Act on `context.fileId` rather than the active file: with split editors, or when focus is elsewhere, the active file can be a different one. Filter on `context.engineId` to add items only for your engine's results. Provider and item `when` expressions see the same values as `tableSelection.fileId` and `tableSelection.engineId` (e.g. `when: "tableSelection.engineId == 'mongodb'"`); `activeFile.*` in a table menu `when` refers to the active file, not the grid's.

### 7.6 Tooltips

| Method | Type | Description |
|--------|------|-------------|
| `tooltip.registerTooltipSection(c)` | `TooltipSectionContribution` | File tab tooltip |

### 7.7 Settings

| Method | Type | Description |
|--------|------|-------------|
| `settings.registerSettings(s)` | `SettingDefinition[]` | Register settings |
| `settings.registerAdvancedRenderer(r)` | `AdvancedRenderer` | Custom settings UI |
| `settings.registerAdvancedValidator(v)` | `AdvancedValidator` | Settings validation |
| `settings.getValue<T>(id)` | `T \| undefined` | Read the current effective value without resolving secrets; returns `undefined` until the settings service is ready |
| `settings.getAllValues()` | `Readonly<Record<string, unknown>>` | Snapshot all effective values |
| `settings.subscribe(cb)` | `Disposable` | Subscribe to effective-value changes |
| `settings.open(id?)` | `void` | Open Settings, optionally selecting a specific setting ID |
| `settings.setValue(id, value)` | `Promise<AdvancedValidationResult>` | Set a registered setting, validated and saved like an edit in Settings (0.21) |
| `settings.readModuleValues(moduleId)` | `Promise<Readonly<Record<string, unknown>>>` | The stored values of any settings module, also one no plugin registers (0.21) |
| `settings.runOnce(id, run)` | `void` | Run `run` once per installation, after settings are loaded (0.21) |
| `settings.copySecrets(value)` | `Promise<T>` | A deep copy of `value` with its own vault copy of every `{ secretRef }`, for cloning a setting (0.23) |
| `settings.storeSecret(plaintext)` | `Promise<SecretRefValue>` | Store a secret the plugin already has, e.g. from a pasted connection string (0.25) |

Use `context.components.PasswordFieldInput` in advanced settings renderers for credentials. The component stores plaintext through the host vault and reports only a `SecretRefValue` to the plugin.

**A text field with suggestions** (since 0.27). `context.components.Combobox` is for a value the user picks from a list or types freely, such as an index pattern, a topic or a database, in a settings renderer, a catalog panel or your own view. Its list is drawn above the rest of Queryeer, so a panel or scroll container around the field doesn't cut it off, and it opens above the field when there's no room below. It opens on typing, the Down arrow, Page Down or its ▾ button; the arrow keys move the highlight, Page Down and Page Up a list's height at a time (since 0.29), and the list scrolls to keep it in view; Enter or a click chooses an option. Escape closes the list without closing a dialog around it, and scrolling outside the list closes it too, as a native select does. Props (`ComboboxProps` from `@queryeer/api/components/Combobox`):

- `value` and `onChange(value)`, called on each change to the text and when an option is chosen;
- `options`: strings, or `{ value, label?, detail? }` with `detail` shown dimmed after the label;
- `filter`: `"contains"` (default) lists the options containing the text, ignoring case; `"none"` lists `options` as you pass them, when you match the text yourself, e.g. as a wildcard pattern;
- `summary`: a line above the options, e.g. "Loading…" or "40 matching, first 200 shown", shown also with no options; `maxOptions` (200 by default);
- `onOpen()`: called when the list opens, and when the ▾ button is clicked while nothing is listed, e.g. to load the options;
- `placeholder`, `disabled`, `id`, `ariaLabel`, `toggleLabel`, `className`, and `inputClassName` to make the field look like your other inputs.

```tsx
const { Combobox } = context.components;
<Combobox
  id={`topic-${alias}`}
  value={topic}
  onChange={(next) => setProperty("topic", next)}
  options={topics}
  summary={loading ? "Loading topics…" : undefined}
  onOpen={() => { if (topics.length === 0) void loadTopics(); }}
  placeholder="Topic"
/>
```

**Buttons, dropdowns and text fields** (since 0.28). `context.components.Button`, `Select` and `TextField` are Queryeer's own, for a plugin's views, panels, dialogs and settings renderers (§4.6 says when to use them). Each takes every prop of the element it draws, plus (`ButtonProps`, `SelectProps` and `TextFieldProps` from `@queryeer/api/components/Controls`):

- `size`: `"normal"` (default) or `"small"`, for a toolbar or a sidebar;
- `Button`: `variant`, `"secondary"` (default), `"primary"`, `"danger"` or `"ghost"`; `icon`, shown before the label, alone for an icon button (give it an `aria-label`); `pressed`, for a toggle. Its `type` is `"button"` unless given, so it doesn't submit a form around it;
- `Select`: the `<option>`s as children;
- `TextField`: a `type` you type a line of text in, `"text"` (default), `"search"`, `"number"`, `"password"`, `"email"`, `"url"` or `"tel"` (`TextFieldType`). A checkbox, radio button, color or file input is a plain `<input>`.

```tsx
const { Button, Select, TextField } = context.components;
<TextField size="small" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter" />
<Select size="small" value={level} onChange={(event) => setLevel(event.target.value)}>
  <option value="info">Info</option>
  <option value="debug">Debug</option>
</Select>
<Button size="small" icon={<span className="codicon codicon-refresh" />} onClick={refresh}>Refresh</Button>
<Button variant="primary" onClick={save}>Save</Button>
```

A `ref` reaches the element, e.g. to focus a field: `const ref = useRef<HTMLInputElement>(null); <TextField ref={ref} />` (`HTMLButtonElement` for `Button`, `HTMLSelectElement` for `Select`). Your own CSS on a component wins over the host's look, whatever its specificity, e.g. a red border on an invalid field: the host's rules for them are in the cascade layer `queryeer-controls`.

Use `context.components.CollectionSettingsListEditor` for host-styled add, clone, delete, selection, validation markers, read-only behavior, and a caller-rendered detail pane. `context.components.useCollectionSettingsPersistence` provides `persistNow` and debounced persistence helpers; the latest pending debounced value is flushed when the component unmounts.

Since 0.27, two editors for fields in an advanced settings renderer, such as the user's own actions with a `when` and a query template:

- `context.components.WhenExpressionEditor` edits a when-expression, with autocompletion of the variables registered with `whenExpressions.registerVariables` plus its `contextVariables`, and a help popover of the ready-made expressions. Props: `value`, `onChange`, `height?` (pixels, 32 by default), `readonly?`, `wordWrap?`, `showInfoPopover?` (true by default), `contextVariables?`.
- `context.components.InlineCodeEditor` is a small code editor with syntax highlighting, without autocompletion, e.g. for a query template. Props: `value`, `onChange`, `language` (e.g. `"sql"`), `height` (pixels, or `"flex"` to fill a container sized by CSS), `readonly?`, `wordWrap?`.

```tsx
const { WhenExpressionEditor, InlineCodeEditor } = context.components;
<WhenExpressionEditor value={action.when} onChange={(when) => update({ when })} height={64} readonly={readonly} />
<InlineCodeEditor value={action.query} onChange={(query) => update({ query })} language="sql" height={180} readonly={readonly} />
```

The list editor only calls `onClone(id)`; the plugin makes the copy. Never copy a `{ secretRef }` into it: both rows would point at one vault entry, so editing or clearing the password of either would change the other's. Since 0.23, `context.settings.copySecrets(row)` returns a deep copy in which every `{ secretRef }`, also nested or in arrays, points at its own copy of the vault entry. The clone keeps a working password, and it works while the vault is locked. A secret that can't be copied becomes `undefined`. Before calling `onClone`, the list editor waits for any password the user just typed to be saved and reported through `onChangeRef`, so read the source row from your latest rows (a ref, not the rendered state). Give the copy its new ID after the call, and append it to your latest rows, since the call is asynchronous:

```tsx
onClone={async (id) => {
  const source = rowsRef.current.find((row) => row.connectionId === id);
  if (source) {
    const copy = { ...(await context.settings.copySecrets(source)), connectionId: crypto.randomUUID() };
    commit([...rowsRef.current, copy], copy.connectionId);
  }
}}
```

A plugin whose `apiVersion` also allows Queryeer before 0.23 checks that `copySecrets` exists, and otherwise leaves the secrets out of the clone.

A password the plugin already has, e.g. from a pasted connection string, goes into the vault with `context.settings.storeSecret(plaintext)` (since 0.25). It asks the user to unlock the vault when it is locked, rejects if they don't, and resolves to the `{ secretRef }` to put where `PasswordFieldInput`'s `onChangeRef` would; the field then shows the password as if typed. The reference is always new; the secret it supersedes stays in the vault, since another row may share it. A failure to store is already shown to the user. Keep the other parsed fields when the user doesn't unlock, and read the row from your latest rows after the call, since the password field may have saved what was typed in the meantime:

```tsx
let password: SecretRefValue | undefined;
if (parsed.password) {
  try {
    password = await context.settings.storeSecret(parsed.password);
  } catch {
    // Vault left locked: fill the rest, the user types the password
  }
}
commit(rowsRef.current.map((r) => (r.connectionId === connectionId
  ? { ...r, ...parsed.fields, ...(password ? { password } : {}) }
  : r)));
```

The settings service may still be initializing while a plugin's `activate` function runs. Plugins that need a setting during activation should register `settings.subscribe` first and read the value from the callback; the callback runs when settings become ready and on later changes. Settings contributions registered after initialization are refreshed and hydrated automatically.

#### 7.7.1 Migrating Settings From Another Module

A plugin that takes over a feature (for example connections Queryeer kept in its own module until now) copies the user's settings once, with `runOnce`, `readModuleValues`, `setValue` and `window.appShell.copySecret`:

```ts
activate(context) {
  context.settings.registerSettings(connectionsContribution); // the plugin's own module
  context.settings.runOnce("connections-from-core.v1", async () => {
    const old = await context.settings.readModuleValues("core.queryengine.payloadbuilder.mongodb");
    const legacy = (old["core.queryengine.payloadbuilder.mongodb.connections"] ?? []) as LegacyConnection[];
    const current = context.settings.getValue<Connection[]>(CONNECTIONS_SETTING_ID) ?? [];
    const known = new Set(current.map((connection) => connection.id));
    const migrated: Connection[] = [];
    for (const connection of legacy.filter((entry) => !known.has(entry.id))) {
      // Never share a secretRef between two settings: editing or clearing one would change the other
      const password = connection.authPassword?.secretRef
        ? await window.appShell.copySecret({ secretRef: connection.authPassword.secretRef })
        : undefined;
      migrated.push(toConnection(connection, password?.found ? { secretRef: password.secretRef } : undefined));
    }
    if (migrated.length > 0) {
      const result = await context.settings.setValue(CONNECTIONS_SETTING_ID, [...current, ...migrated]);
      if (!result.ok) {
        throw new Error(result.message); // runs again on the next start
      }
    }
  });
}
```

- `runOnce` runs after every plugin has activated and settings are loaded, not during `activate`; one registered later runs right away. Tasks run one at a time. Its id is per plugin; use a new id for a new migration. The tasks of a plugin whose `activate` fails don't run.
- Register your settings in `activate` itself (not after an `await` of something else), so they are loaded when the task runs.
- It counts as done only when `run` resolves, after what it changed is saved. One that throws is logged and runs again on the next start, so keep it safe to repeat: skip what is already there (by id), as above. `setValue` reports a failure in its result rather than throwing: throw it, as above, or the task counts as done.
- Until the task has run, the plugin's own settings don't have the migrated values yet; UI that reads them with `getValue` should `subscribe`.
- Keep ids (such as `connectionId`) the same, so saved files that refer to them keep working, and leave the old module as it is.
- `readModuleValues` returns a copy of what is stored, whether or not a plugin registers the module: `{}` when the module has no file. It throws when the file exists but can't be read, so a migration fails (and runs again) instead of finding nothing to migrate. `setValue` only sets settings a plugin registers.
- `copySecret` copies the encrypted vault entry under a new ref; it works while the vault is locked, and the secret never reaches the renderer. `found` is false for a ref with no entry, or when there is no vault. Copies made by a run that then fails stay in the vault unused; that is harmless.

### 7.8 Native Query Engines

Frontend plugins can bind MIME types to a backend query engine registered under the same engine ID:

```tsx
const engineRegistration = context.queryEngines.registerEngine({
  engineId: "mongodb",
  mimeTypes: ["application/vnd.queryeer.mongodb"]
});

const databases = await context.queryEngines.invoke<string[]>({
  engineId: "mongodb",
  action: "mongodb.databases"
}, { silent: true });

context.queryEngines.registerEditorHeaderItem({
  id: "com.example.mongodb.queryBar",
  engineId: "mongodb",
  title: "Query",
  render: ({ fileId }) => <QueryBar fileId={fileId} />
});

context.queryEngines.registerEditorStatusItem({
  id: "com.example.mongodb.connection",
  engineId: "mongodb",
  alignment: "right",
  render: ({ file }) => <span>{file?.engineBinding?.connectionId ?? "Not connected"}</span>
});

context.queryEngines.registerExecutionContextProvider("mongodb", ({ fileId }) => ({
  engineState: { connectionId: context.files.getFile(fileId)?.engineBinding?.connectionId }
}));

context.queryEngines.onQueryEvent("mongodb", (event, execution) => {
  if (event.method === "queryengine.completed") {
    const { engineState } = event.params as { engineState?: unknown };
    // Persist completed engine state for execution.fileId when needed.
  }
});
```

Editor header items render in an engine-scoped, wrapping strip above the text editor. Return `null` when an item does not apply to the current file; the strip is omitted when no items render content. Users can collapse the strip independently for each file. An item's optional `title` is shown while the strip is collapsed. Host keybindings continue to work inside header controls. A plugin control that needs to own its keys can opt out locally with `data-keybinding-scope="input"`; apply it only to the smallest control subtree that needs the override. Popups may be portalled to `document.body` (e.g. to escape the text pane's `overflow: hidden`); the editor group does not take focus on mousedown inside them, so plain elements such as `div` list options work without `preventDefault()` workarounds.

To open a new query tab with generated text and optionally run it, seed the file with `initialContent` and request the run with `queryEngines.execute`:

```ts
const file = await context.fileMediator.createUntitledFile({
  mimeType: "application/vnd.queryeer.mongodb",
  extension: "mongo",
  title: "orders",
  initialContent: text
});
await context.fileMediator.bindEngine(file.fileId, "mongodb", connectionId);
context.files.setEditorState(file.fileId, "mongodb.database", { connectionId, database });
context.queryEngines.execute({ fileId: file.fileId, text });
```

`initialContent` is applied when the file's editor model is created and leaves the file dirty, so it does not depend on the tab being active. `queryEngines.execute` runs the file now if its query editor shows it, otherwise as soon as the editor switches to it; there is no need to wait for the tab to mount. Pass `text` for a file you just created, since the editor content may not be loaded when the run starts; without `text` the file's current content (or selection) is run. Only one run request is pending at a time, so a later request replaces one that no editor has picked up yet. A request that no editor picks up within 10 seconds (the file isn't shown, sits in an inactive editor group, or was closed) is dropped rather than run later. If the editor is still starting another run when it switches to the file, the request waits and runs once that start finishes; the 10 seconds don't apply while it waits (e.g. on a vault unlock prompt), and restart if the user leaves the file before the request runs. Expired requests are logged with `console.debug`. Bind the engine and set editor state before calling `execute`, since the execution-context provider reads them when the run starts. Since 0.27 `execute` also takes `outputId`, the output to show the result in (e.g. `"core.queryengine.output.text"`), and `format`, the text output's format for this run (e.g. `"plain"`); without them, or when blank, the user's choice applies. Neither changes the user's choice for later runs. With `engineId` and `engineState` (since 0.27, together with `text`) the query runs on that engine and state, e.g. `{ connectionId, database }`, instead of the file's binding: the file only lends its output panel, its binding and text stay as they are, and query-event listeners see the run with `standalone: true`, so don't record its session or database on the file. The backend runs it under a file id of its own, outside the file's session. The output's status bar still shows the file's connection, and actions on the result rows run on the file's binding. A tree action that shows its result in the active editor's output does this.

To run a query without an editor, e.g. to copy a small result or put it in a new tab, use `queryEngines.executeAndCollect` (since 0.27). It resolves to every result set, `{ resultSets: [{ schema: { columns }, rows }] }`, and keeps all rows in memory, so use it for small results. The run has no file, so pass what the engine needs in `engineState`: its file id matches no file, so execution-context providers that look up the file add nothing (a provider that doesn't must leave such a run alone), and query-event listeners see it under that id. It asks the user to unlock a locked vault, and rejects with the backend's message when the query fails:

```ts
const { resultSets } = await context.queryEngines.executeAndCollect({
  engineId: "mongodb",
  text: "db.orders.countDocuments({})",
  engineState: { connectionId }
});
```

`queryEngines.getOutputs()` (since 0.27) lists the outputs a user can pick for a query's rows, `{ id, title }[]`, as the toolbar's output picker does, e.g. for a setting whose value you pass to `execute` as `outputId`.

A cell larger than the backend's inline limit (16 KB by default) reaches the grid, and a table context menu item, as a `QueryLargeValueCell` (`kind: "largeValue"`) with a `preview` and a `ref`. `queryEngines.readLargeValue(ref)` (since 0.25) reads the full value, `{ ref, content, logicalType, byteLength, contentType? }`, as the value preview does, e.g. to copy a large document:

```ts
const text = cell !== null && typeof cell === "object" && cell.kind === "largeValue"
  ? (await context.queryEngines.readLargeValue(cell.ref)).content
  : String(cell);
```

A value is kept until its query file runs again, closes, or the backend restarts; after that the call rejects. Read it when the user acts on the cell, not later.

**Query plans** (since 0.27). An engine whose backend can explain a query registers which of its files support plans, and core shows Estimated Plan and the Actual Plan toggle for them, in the toolbar and as the commands `core.queryengine.showEstimatedPlan` and `core.queryengine.toggleActualPlan`:

```ts
disposables.push(context.queryEngines.registerQueryPlanSupport("example", {
  supportsQueryPlan: (file) => file.engineBinding?.connectionId !== undefined,
  // Optional: when the answer may change, e.g. after a connection's server version is known. Returns a Disposable.
  subscribe: (listener) => ({ dispose: connectionStore.subscribe(listener) })
}));
```

Estimated Plan runs the query with the intent `plan.estimated`, and a normal run with Actual Plan pressed with `plan.actual`; both ask for `{ capability: "plan", kind: "graph" }` in `requestedArtifacts`. The backend engine reads them from `QueryExecuteOptions` and returns the plan as a graph artifact with `QueryPublisher.completed(..., artifacts, ...)` ([BACKEND_PROTOCOL.md](documentation/BACKEND_PROTOCOL.md)); core shows it in the Query Plan output. `supportsQueryPlan` is asked for files bound to the engine; it also sets the when-expression value `hasActiveQueryPlanDialect` for the active file. A file is supported when any registration for its engine accepts it.

**Comparing query plans** (since 0.28). Every run from an editor goes into the query history, with its plans, and Compare Query Plans shows two runs' plans side by side. Core compares any engine's plans: it matches operators from the roots down by the vertex `label` and the `table`/`object` and `index` properties, never by vertex id, and compares the properties it knows (`estimatedCost`, `estimatedCostPercent`, `estimatedRows`, `actualRows`, `actualRowsRead`, `actualElapsedMs`, and the totals below). An engine can do better with `compare`, the same for all its plans or by the run (the run's file may be closed by then):

```ts
disposables.push(context.queryEngines.registerQueryPlanSupport("example", {
  supportsQueryPlan: () => true,
  compare: {
    // Also compare these vertex or document properties; one with a core metric's id replaces it
    metrics: [{ propertyId: "spills", direction: "lowerIsBetter", absoluteMinimum: 1 }],
    // The same key for the same operator in two plans, e.g. operator and index; undefined when it has none
    matchKey: (vertex) => vertex.description ? `${vertex.label}|${vertex.description}` : undefined
  }
  // or: compare: (run) => supportFor(run.connectionId)
}));
```

A plan graph may carry totals for the whole statement in `GraphDocument.properties`, in a group with id `statement` ([BACKEND_PROTOCOL.md](documentation/BACKEND_PROTOCOL.md) §6.3.1); well-known ids are `cpuMs`, `elapsedMs`, `logicalReads`, `physicalReads`, `memoryGrantKb`, `compileMs` and `warnings`. In Java, `new GraphDocument(id, title, description, layout, vertices, edges, properties)`; the constructor without `properties` stays. A JDBC dialect gives its `compare` as `queryPlanCompare` on its dialect contribution (§7.12).

A MIME type claimed through `queryEngines.registerEngine` is owned by that engine. `fileMediator.bindEngine` rejects attempts to bind a file with that MIME type to another engine; MIME types not claimed by an engine remain freely bindable.

Execution-context providers and query-event listeners are filtered by the supplied engine ID, so a contribution only observes and decorates that engine's executions. Providers may return `engineState`, query `options`, or both. Returned `options` replace the existing options object, so spread `context.options` when returning options to preserve values such as `maxRows` and `timeoutMs`. The provider also decorates `queryEngines.invoke` calls that include a `fileId` and object payload without an explicit `engineState`. `queryEngines.invoke` resolves to exactly what the backend provider's `QueryEngineProvider.invoke(fileId, action, payload)` returns, serialized as JSON (`undefined` when it returns `null`). The promise rejects with an `Error` when the provider throws (with its message) or when the backend isn't running. When a secret is needed and the vault is locked, it asks the user to unlock it and retries; with `{ silent: true }` it doesn't ask, and rejects unless the vault can be unlocked without asking. Tests or tools that talk the stdio protocol directly see the same value one level deeper: the `queryengine.invoke` response is `{ "result": { "result": <value> } }`. External plugins are loaded once at startup and are not hot-reloaded.

### 7.9 Quick Commands (Command Palette)

| Method | Type | Description |
|--------|------|-------------|
| `quickcommand.registerProvider(p)` | `QuickCommandProvider` | Command palette items |
| `quickcommand.open(query?, { when? })` | `void` | Opens the palette with `query` typed in, e.g. a provider's `prefix` to show only its items; with `when`, only when that when-expression is true. Since 0.27 |

### 7.10 Outline

| Method | Type | Description |
|--------|------|-------------|
| `outline.registerOutlineProvider(r)` | `OutlineProviderRegistration` | Outline/symbol provider |
| `outline.registerSupplementaryOutlineProvider(r)` | `OutlineProviderRegistration` | Additional outline provider |

Every type with content category `"text"` gets `@outline-pattern` sections from core, a plugin's types too (since 0.25): a comment in the first 20 lines such as `// @outline-pattern: /\/\/##(.*)/` lists each matching line, next to the type's own outline. A plugin doesn't register anything for it.

### 7.11 Notifications

| Method | Type | Description |
|--------|------|-------------|
| `notifications.notify(req)` | `NotificationRequest` | Show a notification |
| `notifications.list()` | `NotificationRecord[]` | List all notifications |
| `notifications.unreadCount()` | `number` | Unread count |
| `notifications.markRead(id)` | `void` | Mark notification as read |

**The Console log** (since 0.27). `context.log.info(message)`, `warn(message)` and `error(message, error?)` write to the Console panel with your plugin's id as the source, e.g. why an action the user started failed, when a notification would be too much. An error also counts in the Console's badge while the panel is closed. `error` adds the error's message to `message` and passes the error itself to the developer tools' console, with its stack.

### 7.12 JDBC Drivers

JDBC dialect frontend plugins can register driver metadata through `jdbcDrivers.registerDriver(contribution)`. It stays on the context in 0.27, not on `JDBC_SERVICE`: Queryeer manages drivers for the whole app, and the user's approval belongs to the plugin that registers the driver. Core's Database Drivers settings (the built-in `core.jdbcdrivers` plugin since 0.27) handle status, periodic update checks, notifications, and managed installation. The plugin host records the activating plugin as the contribution owner.

Since 0.27 a plugin that opens connections can also ask about a dialect's driver and act on it, without core internals:

| Member | Description |
|--------|-------------|
| `getDriverState(dialectId)` | `JdbcDialectDriverState`: `installed`, `missing` (core can install it), `restartPending`, `incomplete` (its files don't match; an update repairs it) or `unmanaged` (no registered driver, so the user places it in `libShared/`) |
| `subscribeToDriverStates(listener)` | Called when a state may have changed; returns a `Disposable` |
| `offerInstall(dialectId)` | After a failed connection: offers to install a missing driver, or to repair an incomplete one. Once per dialect in a session |
| `installDriver(dialectId)` | Installs the driver, asking the user first; a failure is shown to the user |
| `restartBackend()` | Restarts the backend so installed drivers load; deferred while queries run |
| `openDriverSettings()` | Opens the Database Drivers settings |

The primary artifact uses Maven Central coordinates. Contributions may add typed, platform-constrained native companion archive declarations. Set `versionLockedToDriver: true` when an applicable companion must share the primary driver's lifecycle and derived release version; the UI keeps separate status rows but exposes one package action. Core manages any plugin's driver, after the user confirms its first install: until then its status has `approvalRequired: true`, and the settings UI shows an approval dialog with the plugin, the Maven coordinates, the companions' sources and the `downloadPageUrl`, so set that to the driver's licence or download page. Changing what the declaration downloads asks again. Since 0.24 there are no built-in drivers that skip it. For approved providers, duplicate runtime files are moved to recoverable provider-specific `disabled` folders before Java starts; retained version sets are exposed through `JdbcDriverStatus.disabledSets` and can be restored through the common settings UI. A native companion installs under its archive entry's file name. See [`documentation/JDBC_DRIVER_MANAGEMENT.md`](./documentation/JDBC_DRIVER_MANAGEMENT.md).

### 7.12.1 JDBC Dialects

A JDBC dialect is mostly backend: a `JdbcDialect` registered with the JDBC engine's `JdbcRuntimeService` (§3.3.1), which lists it in JDBC settings and builds its URL.

**Connection form from the backend.** Override `JdbcDialect.connectionSetup()` to return the form's fields (`JdbcConnectionSetupDefinition`). The JDBC settings editor renders the form from them, so a dialect needs no frontend code for it:

```java
@Override
public Optional<JdbcConnectionSetupDefinition> connectionSetup()
{
    return Optional.of(new JdbcConnectionSetupDefinition(List.of(
            new JdbcConnectionFieldDefinition("host", "Host", JdbcConnectionFieldType.TEXT, true, null, List.of(), null, null),
            new JdbcConnectionFieldDefinition("port", "Port", JdbcConnectionFieldType.NUMBER, false, null, List.of(), 3306, null),
            new JdbcConnectionFieldDefinition("username", "Username", JdbcConnectionFieldType.TEXT, true, null, List.of(), null, null),
            new JdbcConnectionFieldDefinition("password", "Password", JdbcConnectionFieldType.SECRET, false, null, List.of(), null, null))));
}
```

- Field ids are the keys of the connection's properties, which `buildUrl(properties)` and `openSessionConnection` read (`username`, `password`).
- Types: `TEXT`, `NUMBER`, `SECRET` (stored as the connection's password in the security vault, not in its properties), `BOOLEAN`, `SELECT` (with options), `FOLDER_PATH` and `FILE_PATH` (with a browse button that picks a folder or a file).
- A field's default is shown, and saved with the connection when the form is rendered from the fields.
- `visibleWhen` shows a field only when every field it names has one of the listed values; a field's default counts when it has no value. For example, a username for two of four authentication types: `Map.of("authType", List.of("SQL_SERVER_AUTH", "WINDOWS_NTLM_AUTH"))`.
- The backend runs on the user's machine, so `connectionSetup()` can leave out what doesn't apply to its platform, such as a Windows-only option. A stored value that is no longer offered still shows in its `SELECT`.
- Derived from the fields: a required, visible, non-secret field that is empty marks the connection invalid; the connection's subtitle is `host:port/database` when there is a `host` field, else the first required field's value.
- Without `connectionSetup()`, the dialect gets the generic JDBC URL, username and password form.

**Frontend additions** (`context.services.require(JDBC_SERVICE).dialects.registerDialect`, returns a `Disposable`; before 0.27 `context.jdbcDialects.registerDialect`), only for what the fields cannot describe:

| Field | Description |
|-------|-------------|
| `dialectId` | The backend dialect's id |
| `ConnectionForm` | A hand-written form replacing the one rendered from the fields (`JdbcDialectConnectionFormProps`); provide `subtitle` and `validate` with it |
| `subtitle(properties)` | The connection's line in the connections list |
| `validate(properties)` | Problems; any problem marks the connection invalid |
| `supportsQueryPlan` | The backend dialect implements `queryPlanExecutor()`. Turns on Estimated Plan and the Actual Plan toggle for the dialect's files (the JDBC engine registers them with core's query plan support, §7.8); core then runs the query with the intent `plan.estimated` or `plan.actual` and asks for a plan graph (`{ capability: "plan", kind: "graph" }`), and the backend routes it to `queryPlanExecutor()` |
| `queryPlanCompare` | How Compare Query Plans compares the dialect's plans: `metrics` and `matchKey`, as `compare` of query plan support (§7.8). The JDBC engine uses it for runs on the dialect's connections. Since 0.28 |

The SQL Server, PostgreSQL and SQLite plugins, which moved out of core in 0.24, use the fields only: SQL Server's (`SqlServerConnectionSetup`) with `visibleWhen` and a Windows-only option, SQLite's file as a `FILE_PATH` field.

**JDBC connections.** The connections are the setting `core.queryengine.jdbc.connections`, which a plugin reads and writes with `context.settings.getValue` and `setValue`. `JDBC_SERVICE.connections` lists them (since 0.27, read only, §3.3.4); this setting is the contract for a plugin that creates a connection, e.g. the SQLite plugin's screen for an opened database file. Its value is an array of:

| Field | Description |
|-------|-------------|
| `connectionId` | Unique id; a new connection takes `crypto.randomUUID()` |
| `title` | Optional name shown in the connections list and selector |
| `dialectId` | The backend dialect's id |
| `properties` | The dialect's field values by field id (`connectionSetup()`), without the `SECRET` field |
| `password` | Optional secret reference (`{ secretRef }`), the `SECRET` field's value; leave it out rather than writing a plain password |
| `enabled` | `false` hides the connection from selectors |
| `url`, `username` | Only for the generic JDBC dialect |
| `color` | Optional color the connection's name is shown in |

Write the whole array back with the other connections unchanged, including fields this table doesn't list. To open a query file on a connection, create it with `fileMediator.createUntitledFile({ mimeType: "application/sql", extension: "sql" })` and bind it with `fileMediator.bindEngine(fileId, "jdbc", connectionId)`.

### 7.12.2 Action templates

Users define their own query actions in settings: **Tree Actions** run on a node in the SQL Databases tree, **Symbol Actions** on a symbol under the cursor in the editor, **Table Actions** on rows of a result grid. A plugin offers ready-made ones as templates; the user creates an action from a template, and nothing runs until they do.

| Method | Returns | Description |
|--------|---------|-------------|
| `services.require(JDBC_SERVICE).treeActions.registerTemplate(template)` (before 0.27 `jdbcTreeActions`) | `Disposable` | `TreeActionTemplateContribution`: `id`, `title`, `description?`, `order?`, `action` (`label`, `when`, `query`, `mode`: `"execute"` or `"render"`, `outputTarget`: `"output"`, `"clipboard"`, `"newQuery"` or `"newQueryAndExecute"`, `outputId?`, `order?`) |
| `symbolActions.registerTemplate(template)` | `Disposable` | `SymbolActionTemplateContribution`: `id`, `title`, `description?`, `order?`, `action` (`label`, `when`, `query`, `order?`; `outputId?` can be set but symbol actions don't use it yet) |
| `tableActions.registerTemplate(template)` (since 0.27) | `Disposable` | `TableActionTemplateContribution`: `id`, `title`, `description?`, `order?`, `action` (`label`, `when`, `query`, `mode`: `"execute"` or `"render"`, `outputTarget`: `"output"`, `"clipboard"`, `"newFile"` or `"newFileAndExecute"`, `order?`) |

A later template with the same `id` replaces an earlier one, and disposing a replaced registration does nothing. `${…}` in a query is replaced with the expression's value. What the expressions can read:

- **Tree action:** `when` and `query` see the command context (§7.4, so `activeFile` too) plus the clicked node as `node`: `kind`, `name`, `fullName`, `nodeType`, `connectionId`, `dialectId` and `attributes` (e.g. `node.attributes.catalog`, the node's database).
- **Table action:** `when` and `query` see the command context plus `tableData`: `columns` (`name`, `type`), `rows` (objects by column name), `primaryRowIndex`, `selectedRowIndexes` and `selectedColumnIndexes`, e.g. `${fn.sql.literal(tableData.rows[tableData.primaryRowIndex].id)}`.
- **Symbol action:** `when` sees the command context plus `symbol`: `kind`, `name`, `fullName`, `detail` and `attributes`. The `query` sees **only** `symbol`, not `activeFile`. The query runs in the file, so it can use the file's current database through SQL (e.g. MySQL's `DATABASE()`).

```ts
context.services.require(JDBC_SERVICE).treeActions.registerTemplate({
  id: "com.example.jdbc.treeAction.selectTop100",
  title: "Example: Select Top 100 Rows",
  action: {
    label: "Select Top 100 Rows",
    when: "node.dialectId == 'example' && (node.kind == 'table' || node.kind == 'view')",
    query: "select * from ${node.fullName} limit 100",
    mode: "execute",
    outputTarget: "output"
  }
});
```

### 7.13 Dialog

| Method | Type | Description |
|--------|------|-------------|
| `dialog.showMessage(opts)` | `Promise<DialogResult>` | Show message dialog |
| `dialog.showOpenDialog(opts)` | `Promise<OpenResult>` | Open file/folder dialog |
| `dialog.showSaveDialog(opts)` | `Promise<SaveResult>` | Save file dialog |

### 7.14 Menu

| Method | Type | Description |
|--------|------|-------------|
| `menu.registerMenuItem(item)` | `MenuItemContribution` | Native menu item |
| `menu.rebuildMenu()` | `Promise<void>` | Rebuild native menu |

### 7.15 About

| Method | Type | Description |
|--------|------|-------------|
| `about.registerChangelog(entry)` | `PluginChangelogEntry` | Plugin changelog entry |

### 7.16 Assistant (AI)

| Method | Type | Description |
|--------|------|-------------|
| `assistant.registerToolContribution(t)` | `AssistantToolContribution` | AI assistant tool |
| `assistant.registerContextContribution(c)` | `AssistantContextContribution` | AI assistant context |

### 7.17 Time series dashboards (since 0.26)

A live dashboard of a server's vital signs in a tab of its own: line charts, stat tiles and tables, polled while the tab is open, with up to 1 hour of history in memory. It isn't a monitoring system: nothing is kept after the tab closes or across restarts. Types: `@queryeer/api/plugin/TimeSeries`; the design: `documentation/TIMESERIES_SPEC.md`.

A plugin registers a factory per dashboard kind, and opens dashboards of that kind with params. The tab keeps only the kind and the params, so after a restart it comes back stopped, with a Start button that calls the factory again. Opening the same kind with the same params again focuses the open tab.

```ts
context.timeseries.registerDashboard("overview", ({ connectionId }) => ({
  title: `MongoDB: ${connectionTitle(connectionId)} (Overview)`,
  // The tab takes the icon and colour (Settings → Files) of your query files
  mimeType: "application/vnd.queryeer.mongodb",
  intervalMs: 5000,
  metrics: [
    { id: "ops.query", label: "query", kind: "counter", unit: "ops" },
    { id: "connections", label: "current", kind: "gauge", unit: "count" },
    { id: "latency.reads", label: "reads", kind: "ratio", unit: "us" }
  ],
  panels: [
    { kind: "stat", title: "Connections", metric: "connections", thresholds: { warning: 500, critical: 800 } },
    { kind: "line", title: "Operations/s", metrics: ["ops.query"], stacked: true },
    { kind: "line", title: "Read latency", metrics: ["latency.reads"] },
    { kind: "table", title: "Slowest operations", table: "slow", maxRows: 10 }
  ],
  // Your backend action (§5.5.1): one sample per call
  sample: (signal) => context.backend.invoke("overview.sample", { connectionId }, { signal, silent: true })
}));

await context.timeseries.openDashboard("overview", { connectionId });
```

- **The tab:** name what the dashboard is of in `title` (your product and the connection), since tabs of several plugins' dashboards sit side by side. `mimeType` gives the tab the icon and the colour of that MIME type, usually your query files'; without it the tab has a dashboard's.
- **Metric kinds:** report raw values as the server exposes them; core derives what it draws.
  - `gauge`: the current value (connections, cache bytes, lag).
  - `counter`: a cumulative total, drawn per second between two samples (operations, bytes in). A total that goes down (a restart) leaves a gap, not a negative rate.
  - `ratio`: two totals `{ numerator, denominator }`, drawn as Δnumerator / Δdenominator (average latency = Δ total time / Δ operations). No point when the denominator didn't move.
  - Rates use the sample's own `time`, not when the poll ran, so a late poll doesn't spike.
- **A sample:** `{ time, values, tables? }`. A value is a number, a ratio's two totals, or `null` when it isn't available; a record of them by label makes a series per label (e.g. per replica set member). A metric left out of a sample has no point there.
- **Units:** `count`, `ops`, `bytes`, `ms`, `us`, `s`, `percent`; values are scaled for display (1.2k ops/s, 3.4 MB/s, 850 µs).
- **Panels:** `line` (one or more metrics, optionally `stacked`, fixed `min`/`max`), `stat` (the latest value, large, with a sparkline and `thresholds`), `dial` (the latest value on an arc from `min`, default 0, to `max`, with the same `thresholds` marked on it; for a percentage or a fill level), and `table` (the latest `tables[name]` of a sample). Stat tiles and dials go first in a row; charts and tables follow, two per row when there is room.
- **Polling, core's job:** one sample at a time (a slow one skips the poll that was due), a failure shown in a strip and backed off (2×, 4×… the interval, at most a minute) until a sample succeeds. `signal` aborts when the tab closes, the user pauses, or a sample takes 3 intervals; pass it to `invoke` (`signal`, since 0.26), which then stops waiting. The user picks the window (5 min, 15 min, 1 h), the interval (yours, 1 s, 5 s or 15 s), pauses, clears, zooms by dragging, hides series in the legend, and copies a panel's data as CSV.
- **A chart in your own view:** `context.components.TimeSeriesChart` draws `{ times, series }` you already have, with the same colours, legend and tooltip, without polling. E.g. a log search's histogram: the buckets of a `date_histogram` as `times`, a series per value of a breakdown field, `stacked`:
  - `style: "bars"` draws a bar per time, starting at it. With `bucketMs` (the histogram's interval) a bar is about one bucket wide, the tooltip shows the bucket's span and a pick gets its range; without it, bars are as wide as the smallest gap between two times. Give `range` up to the end of the last bucket. Stacked bars stand on the visible series below them; a `null` is no bar.
  - `onZoom(range)`: the user dragged out a time range, e.g. to search it.
  - `onPick({ index, time, range })`: the user clicked a bucket (or a line's sample), e.g. to list its hits. A press that moves more than 3 px is a drag (zoom) instead, never both. The chart doesn't change on a pick; what it shows next is yours to pass.
- **Theme:** series use the theme variables `--chart-series-1` … `--chart-series-8`, which the built-in themes set. A custom theme can set its own; one that doesn't keeps those of the theme applied before it (or, when none set them, a built-in palette).

---

### 7.18 Graphs (since 0.27)

Queryeer's graph editor (`GRAPH_DOCUMENT_EDITOR_ID` from `@queryeer/api/graph/constants`) shows a `GraphDocument` (`@queryeer/api/graph`): vertices, edges, layout and properties. A plugin shows its own graphs in it, e.g. a database's schema:

- **A file type for them.** Register a MIME type with `files.registerMimeResolver`, and `files.registerEditorResolver((file) => file.mimeType === MY_GRAPH_MIME_TYPE ? GRAPH_DOCUMENT_EDITOR_ID : undefined)`.
- **A new graph.** `fileMediator.createUntitledFile({ mimeType, extension, title, initialContent: JSON.stringify(graph) })`. The file is dirty until the user saves it.
- **A new graph for an open file**, e.g. after a refresh: `context.graphs.setGraph(fileId, graph)`. The editor shows it and the file is marked dirty. It throws for a file that isn't open.
- **Your own vertex look.** `graphNodeTypes.registerNodeType({ kind, component })` renders the vertices of that `kind` with your component, which gets `{ data: { vertex, direction }, selected }`. Place `context.components.GraphHandle` in it where edges attach: `type` (`"source"` or `"target"`), `position` (`"top"`, `"right"`, `"bottom"` or `"left"`) and an `id` that an edge's `sourceHandle` or `targetHandle` names. Use it rather than bundling `@xyflow/react`: handles of a second copy of React Flow don't connect.

The "Graph Vertices" view in the sidebar lists the active graph's vertices, to filter them and pick the ones the editor shows, for every file the graph editor shows.

## 8. Debugging & Testing

### 8.1 Frontend Debugging

- Open Chrome DevTools: **View → Toggle Developer Tools** (or `Ctrl+Shift+I`)
- Check the **Console** tab for plugin load errors and diagnostics
- The Vite dev server provides HMR for internal plugins during development
- Logging from plugins appears in the renderer console

### 8.1.1 Dev-Mode: Vite `fs.allow` for External Plugins

In **dev mode** (`npm run dev`), external plugin modules are loaded via the Vite dev server at `http://localhost:5173/@fs/<path>/plugin.js`. The Vite dev server restricts file access to paths in its `server.fs.allow` list.

The following directories are allowed by default:

- `queryeer-desktop/packages/app/` (renderer root)
- `queryeer-desktop/` (project root)
- `plugins/` (built-in plugins)
- Queryeer's default per-user managed plugins directory
- each folder in `QUERYEER_DEV_PLUGINS` (§8.4), and its real path when it is a link

If you move the per-user plugins directory outside Queryeer's default app-data location, dev-mode dynamic imports are not supported until a managed plugin serving protocol is added.

In **production mode** (`file://` protocol), this restriction does not apply.

### 8.1.2 Dev-Mode: React Module Resolution

In **dev mode**, the Vite dev server transforms external plugin modules loaded via `/@fs/`. If a plugin uses `--external:react --external:react-dom` in its esbuild build (see §9.1), the plugin output contains bare `import` specifiers:

```js
import { useCallback } from "react";
```

Vite resolves these to its pre-bundled dependencies — the **same React instance** used by the host.

### 8.1.3 Production Mode: Import Map

In **production mode** (`file://`), bare specifiers cannot be resolved by the browser because the module is loaded directly via `import("file:///...")` — it does not go through Vite's transform pipeline. The app handles this with a browser-native **import map** injected into the HTML at build time.

The build generates separate entry chunks for each shared library (`external-react.js`, `external-react-dom.js`, etc.) that re-export the host's React instances. The import map tells the browser how to resolve bare specifiers to these chunks:

```html
<script type="importmap">
{
  "imports": {
    "react":                 "./assets/external-react.js",
    "react/jsx-runtime":     "./assets/external-react-jsx-runtime.js",
    "react-dom":             "./assets/external-react-dom.js",
    "react-dom/client":      "./assets/external-react-dom-client.js"
  }
}
</script>
```

When a plugin module contains `import { createRoot } from "react-dom/client"`, the browser resolves it to `./assets/external-react-dom-client.js`, which re-exports `createRoot` and `hydrateRoot` from the host's `react-dom/client`.

No action is required from plugin authors — this works transparently.

### 8.1.4 Error Boundary — Plugin Crash Isolation

Plugin-provided React components are wrapped in `<PluginErrorBoundary>` at most render sites. If a plugin's render function throws:

- The error is caught and logged to the console
- Only that component's area shows a fallback UI (plugin name + error message)
- The rest of the app continues to work normally

Currently guarded render sites:

| Area | Component | Render call |
|------|-----------|-------------|
| Sidebar panels | `Sidebar.tsx` | `view.render()` |
| Editor pane | `EditorPane.tsx` | `activeEditor.render()` |
| Welcome page | `WelcomePage.tsx` | `welcome.render()` |
| Status bar items | `StatusBar.tsx` | `item.render()` |
| Bottom panel tabs | `ShellApp.tsx` | `tab.render()` |
| Query output views | `OutputPanel.tsx` | `contributor.render()` |

See §10.7 for render sites that are **not** yet guarded.

### 8.2 Backend Debugging

- Backend logs appear on stdout/stderr (the backend runs as a subprocess)
- Set the `LOG_LEVEL` environment variable to `DEBUG` for verbose output
- The `backend.runtimeStatus` notification provides backend plugin health in the frontend

### 8.3 Plugin Diagnostics

The bootstrap process collects `loadErrors` for any plugins that fail to load. These are surfaced in the application UI when diagnostics are enabled.

### 8.4 The development loop: developer plugin folders and Restart Backend and Reload

Since 0.20.0, Queryeer loads plugins in place from your build output, and restarts its backend without quitting.

**Developer plugin folders.** Set `QUERYEER_DEV_PLUGINS` to plugin folders before starting Queryeer (or `npm run dev` in core). Separate them like `PATH`: `;` on Windows, `:` elsewhere. Each folder is one plugin, laid out like an installed one: `plugin.json`, `lib/*.jar`, the frontend bundle.

```powershell
$env:QUERYEER_DEV_PLUGINS = "C:\src\my-plugins\dist\com.queryeer.jdbc.mysql-0.1.0"
& "C:\Program Files\Queryeer\Queryeer.exe"
```

- They aren't installed and aren't in the lockfile. They are always enabled, and they replace an installed plugin with the same `plugin.json` id, so you can keep the released version installed. The whole installed plugin is replaced, frontend and backend, even when the folder has only one of the two.
- A folder isn't loaded, on either side, when its id starts with `core.` or `queryengine.` (built-in plugins can't be replaced), when an earlier folder has the same id, or when `plugin.json` names a frontend module that doesn't exist yet. **Tools → Plugins** lists the folders under "Developer plugin folders", with the reason for each one that isn't loaded.
- If a folder's backend fails to load (for example a half-written build), the backend logs why and starts without it; the installed plugin with that id stays replaced.
- Safe mode (`--safe-mode`) skips them, like other external plugins.
- The frontend is imported from the folder itself. The backend loads a copy that Queryeer makes on every backend start, under `dev-plugin-copies` in Queryeer's app-data folder. The JVM keeps the jars it loaded open, and on Windows that locks them; because it loads copies, your build can overwrite the folder while Queryeer runs. Linked files are copied as files.

**Restart Backend and Reload** (command `core.backend.restartAndReload`; Tools → Dev → Restart Backend and Reload, the command palette, or the status bar item shown while developer plugin folders are set) stops the backend, applies pending JDBC driver changes, copies the developer folders again, starts the backend, and then reloads the window. Plugin discovery runs again on both sides, so a plugin's frontend and backend come from the same build. It is refused while queries run, with a notification saying so.

In dev mode (`npm run dev` in core), Vite watches the modules it serves, so rebuilding a frontend can reload the window by itself before you restart the backend. Run **Restart Backend and Reload** after a rebuild that touched the backend.

| Change | How to pick it up |
|---|---|
| Frontend only | Rebuild, then **Reload Window** |
| Backend, or both | Rebuild, then **Restart Backend and Reload** |
| `plugin.json` | **Restart Backend and Reload** |
| The list of folders in `QUERYEER_DEV_PLUGINS` | Restart Queryeer |

### 8.5 Testing Patterns

**Frontend unit test (Vitest):**

```typescript
import { describe, it, expect, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";

function createMockContext(): PluginContext {
  return {
    commands: {
      registerCommand: vi.fn(), executeCommand: vi.fn(), canExecuteCommand: vi.fn(),
      getContext: vi.fn(() => ({})), onContextChanged: vi.fn(() => ({ dispose: vi.fn() })),
      createContextScope: vi.fn(() => ({ update: vi.fn(), activate: vi.fn(), dispose: vi.fn() }))
    },
    layout: {
      registerView: vi.fn(),
      registerEditor: vi.fn(),
      registerToolbarAction: vi.fn(),
      // ... mock all required registries
    },
    tooltip: { registerTooltipSection: vi.fn() },
    notifications: { notify: vi.fn(), list: vi.fn(), /* ... */ },
    // ...
  } as unknown as PluginContext;
}

describe("MyPlugin", () => {
  it("should register a view on activate", () => {
    const context = createMockContext();
    myPlugin.activate(context);
    expect(context.layout.registerView).toHaveBeenCalledOnce();
  });
});
```

**Backend unit test (JUnit 5):**

```java
import static org.mockito.Mockito.*;
import org.junit.jupiter.api.Test;

class MyBackendPluginTest
{
    @Test
    void testActivate()
    {
        var context = mock(BackendPluginContext.class);
        var descriptor = mock(PluginDescriptor.class);
        var plugin = new MyBackendPlugin();
        plugin.activate(context, descriptor);
        // Verify interactions
    }
}
```

**Backend test kit** (since 0.28): `com.queryeer.backend:backend-testkit`, in test scope at Queryeer's version, gives what Queryeer would pass a plugin, without Queryeer:
- `TestPayloadMapper`, a `PayloadMapper` that maps as Queryeer's does (unknown properties ignored, a null primitive is its default), for `context.payloadMapper()`; `TestPayloadMapper.JSON_MAPPER` reads JSON fixtures the same way.
- `InMemoryLargeValueStore`, a `LargeValueStore` that gives the cells Queryeer's gives: inline text up to the inline limit, otherwise a `QueryLargeValueCell` with a preview and a ref that `read` resolves. Small limits, e.g. `new InMemoryLargeValueStore(12, 7)`, test how an engine writes large values.

```xml
<dependency>
    <groupId>com.queryeer.backend</groupId>
    <artifactId>backend-testkit</artifactId>
    <version>${queryeer.version}</version>
    <scope>test</scope>
</dependency>
```

---

## 9. Distribution

### Folder Layout

A plugin can be distributed as either a directory or a `.zip` archive:

```
plugins/
├── my-plugin/
│   ├── plugin.json
│   ├── plugin.js            # Compiled frontend entry (esbuild bundle)
│   ├── lib/                 # Backend jars
│   │   └── my-backend.jar
│   └── deps/                # Backend dependency jars
│       └── ...
└── my-other-plugin.zip      # Zipped plugin archive
```

**Tip:** After running `npm run package`, the output `dist/` contains a ready-to-deploy subfolder named after the plugin. Copy it directly:

```sh
cp -r dist/my-plugin "<queryeer-user-data>/plugins/my-plugin"
```

### Managed Plugin Directory

External plugins are installed per user under Queryeer's managed plugins directory. On Windows this is usually `%APPDATA%\queryeer-desktop\plugins`. Builtin plugins are platform components, are loaded separately, and are not user-manageable plugins.

Queryeer maintains `%APPDATA%\queryeer-desktop\settings\plugins-lock.json` next to the other settings files. The lockfile records discovered external plugin IDs, versions, source paths, enablement, restart requirements, and install integrity metadata (`sha256` archive hash + install timestamp).

Use **Tools -> Plugins** to open the Plugin Manager. The current UI lists external plugins only, shows missing/invalid entries, and toggles enablement for the next app restart. Builtin plugins are intentionally absent from this UI and cannot be disabled.

### Build Configuration

#### `package.json`

List `react`, `react-dom`, and `@queryeer/api` as **`peerDependencies`** — they are provided at runtime by the host app. Also list them in `devDependencies` for local type-checking and development:

```json
{
  "peerDependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "@queryeer/api": "^0.29.0"
  },
  "devDependencies": {
    "@queryeer/api": "^0.29.0",
    "esbuild": "^0.23.0",
    "react": "^18.3.1",
    "typescript": "^5.5.0"
  }
}
```

Pure backend-plugins (no frontend code) can omit `react` and `react-dom`.

#### esbuild Arguments

Add `--external:react --external:react-dom` to the esbuild build command. This prevents React from being bundled into the plugin output. Instead, the plugin emits bare ESM `import` statements that the host resolves — ensuring both the host and all plugins share the **same React instance**.

```sh
esbuild module.ts --bundle --format=esm --jsx=automatic \
  --external:react --external:react-dom   \
  --loader:.ts=ts --loader:.tsx=tsx --loader:.css=text \
  --outfile=dist/plugin.js
```

**Why external?** If React is bundled into the plugin, the browser's native `import()` creates a separate React instance. React hooks (used internally by the host's reconciler) check a global dispatcher that only exists on the host's React, causing `Invalid hook call` errors. Sharing React via `--external` + the host's module resolution avoids this.

**CSS loader:** The `--loader:.css=text` flag causes esbuild to inline CSS files as JavaScript strings (the `injectStyles` helper injects them as `<style>` elements at activation time). CSS is data, not a module, so it does not need to be external.

### Plugin ID Conventions

Use reverse-domain notation for plugin IDs to avoid collisions:

- `com.example.myplugin`
- `my.company.queryeer.plugin`

---

## 10. Current Limitations & Known Gaps

### 10.1 ~~Payloadbuilder Catalog Registration~~ *(Resolved)*

Plugins register Payloadbuilder catalog contributions through the payloadbuilder engine's service (§3.3.4), since 0.27; before that through `context.payloadbuilderCatalog.registerContribution(...)`. The types are exported from `@queryeer/payloadbuilder-api`.

```typescript
import { PAYLOADBUILDER_SERVICE } from "@queryeer/payloadbuilder-api";

context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs.registerContribution({
  catalogId: "my-plugin.catalog",
  title: "My Catalog",
  defaultAlias: "my_catalog",
  allowMultiple: false,
  renderPanel: (props) => <MyPanel {...props} />
});
```

On the backend, a catalog plugin implements `PayloadbuilderCatalogProviderContributor` and registers it with the `PayloadbuilderCatalogProviderRegistry` it gets from `context.services()`. It compiles against `backend-lib-queryengine-payloadbuilder-foundation` with `provided` scope, and declares `queryengine.payloadbuilder` in `plugin.json`, required or optional (§3.3). Since 0.21 `queryengine.payloadbuilder` exports that API and `se.kuseman.payloadbuilder.api.`; a plugin that doesn't declare the dependency doesn't see them.

**Completion and hover** (since 0.22). `editorServices()` returns `PayloadbuilderCatalogSqlEditorServices.NONE` by default. A catalog that implements the `tables` and `columns` system tables (`sys#tables`, `sys#columns`) returns `PayloadbuilderCatalogSqlEditorServices.systemTables()` instead, as the built-in filesystem and HTTP catalogs and the Elasticsearch, Kafka and MongoDB plugins do: table and column completion, hover and symbols from those system tables, and functions from the catalog's `getFunctions()`.

**What a run changes** (since 0.22). After a run, `buildCatalogPatch` says which of the alias's properties the file's catalog panel should now show, for example after `use alias.database = 'x'`. The default reports each input property the query changed. Override it to map changed native properties back to input properties as well, e.g. a connection string back to the `connectionId` of the matching connection. In 0.21 the default reported nothing.

**Running again after a failure** (since 0.24). When a run fails with a `CatalogException` (also as a cause) for an alias, the engine asks that alias's contributor `retryAfterFailure(session, alias, inputProperties, exception)`. Returning a `PayloadbuilderCatalogRetry` with input properties to change runs the query once more with them, and shows its message in the output. The default returns null, which fails the run as before. The typical case is a query that sets its own endpoint (`use es.endpoint = '...'`) while another connection is selected: payloadbuilder's `CredentialsException` then names the alias, and the contributor returns the `connectionId` of the connection with that endpoint.

- **At most one retry,** and only when the failed run published nothing (no rows, no messages) and created or replaced no temp table. A rerun would show those results twice, or fail on `#t already exists`. A query's variables don't stop a retry: each run starts from the session's variables. Otherwise the run fails, its error says to run the query again, and it carries the change as `error.details.engineState`.
- **The panel takes the change in every case:** in the completed run's catalog patch, or from the failure, also when the rerun itself failed.
- **What a rerun can't undo:** writes the failed run made outside the session before it failed, such as an insert into another catalog. A catalog that can't fail before writing shouldn't ask for a retry.
- **The session still holds what the query set** when `retryAfterFailure` is called, so it can read the query's endpoint.
- **`CredentialsException` is in `payloadbuilder-catalog-common`,** which each plugin bundles. Check for it with the plugin's own copy, the one its catalog throws.

**Taking over a built-in catalog** (since 0.21). A plugin can register a catalog with the id of one of the payloadbuilder engine's own catalogs, here called built-in (`filesystem`, `http`, built into Queryeer until 0.28 and part of the `queryengine.payloadbuilder` plugin since 0.29; until 0.24 also `elasticsearch`, `kafka` and `mongodb`, which the verified plugins took over this way), for example to serve it from its own connections. Its contribution replaces the built-in one: on the backend for the rest of the run, with the built-in's actions; on the frontend until the plugin's registration is disposed, which brings the built-in back.

- **Replace both halves.** The built-in frontend panel stores properties for the built-in backend (its `connectionId`s) and calls its actions. A plugin that replaces only the backend half, or whose frontend half is skipped or fails, leaves that panel talking to the plugin's backend: a removed action fails with "No payloadbuilder catalog provides the action …".
- Use the built-in's id exactly (ids are matched ignoring case, and a different spelling is refused on the frontend). Files keep working as long as the plugin keeps the catalog id and the properties it stores, such as `connectionId`.
- Two plugins can't register the same catalog id: the second registration throws. `jdbc` can't be taken over on the backend: it comes from the JDBC plugin (`queryengine.jdbc`, since 0.28), not from payloadbuilder itself.

For complete, released catalogs see the Kafka, Elasticsearch and MongoDB plugins in [`kuseman/queryeer-desktop-plugins`](https://github.com/kuseman/queryeer-desktop-plugins).

### 10.2 Frontend Plugin SDK

There is currently no dedicated plugin scaffolding tool (`create-queryeer-plugin`). Developers must manually set up their project structure.

### 10.3 Plugin Version Resolution

Version compatibility between plugins is not enforced beyond simple dependency ID checks. SemVer range resolution is not implemented.

### 10.4 Plugin Configuration UI

The Plugin Manager shows installed external plugin metadata and supports local ZIP installation, enable/disable, and uninstall. Changes that affect loaded code are applied after restart. Backend activation status is also available through the `backend.runtimeStatus` notification.

### 10.5 Hot-Reload

External plugins are loaded when the window loads (frontend) and when the backend starts (backend). Nothing watches their files: after a rebuild, run **Reload Window** or **Restart Backend and Reload** (§8.4).

### 10.6 Security

Plugins have full access to the backend API (file system, query execution, etc.). There is no plugin signing, integrity verification, or sandboxing beyond classloader isolation.

### 10.7 Unguarded Plugin Render Sites

The following plugin-provided render callbacks are **not** yet wrapped in `<PluginErrorBoundary>`:

| Area | File | Render call | Risk |
|------|------|-------------|------|
| Toolbar actions | `Toolbar.tsx` | `icon({ className })` | Crashes the toolbar row |
| MIME icons | `MenuBar.tsx`, `EditorTabs.tsx` | `<MimeIcon />` | Crashes menu bar / tab bar |
| Panel action icons | `Sidebar.tsx` | `{action.icon}` | Crashes that panel's header |
| Settings advanced renderers | `SettingsModalHost.tsx` | `advanced` (from `renderer.render(...)`) | Crashes the settings modal |
| Flow node configuration | `FlowContextView.tsx` | `renderConfiguration?.({...})` | Crashes the flow context sidebar |
| Toolbar select/menu callbacks | `Toolbar.tsx` | `isVisible()`, `getOptions()`, etc. | Crashes the toolbar |

A throw in any of these still takes down the surrounding UI area.

---

## 11. Upgrading Plugins to 0.20.0

0.20.0 changes the plugin API in ways that can break a plugin built for 0.19. Check each item against your plugin.

### 11.1 Subscriptions return a `Disposable`, not a function

These used to return an unsubscribe function and now return a `Disposable`:

- `files.subscribe`
- `fileMediator.onActiveFileChanged`
- `notifications.subscribe`
- `jdbcDrivers.subscribe`
- `settings.subscribe`
- `assistant.registerContextContribution` and `assistant.registerToolContribution`

Code that calls the result as a function now throws `TypeError: ... is not a function`. Call `dispose()` instead:

```ts
// 0.19
const unsubscribe = context.files.subscribe(listener);
unsubscribe();

// 0.20
const subscription = context.files.subscribe(listener);
subscription.dispose();
```

Every other `register*` and `on*` on `PluginContext` now returns a `Disposable` too. They used to return nothing, so existing code keeps working.

### 11.2 A plugin's identity comes only from `plugin.json`

An external plugin's `id`, `name`, `version` and `description` are read from `plugin.json`. The same fields in the frontend module's `manifest` are ignored; a plugin that still sets them loads, with a warning in the console when they differ from `plugin.json`.

- Type the module as `ExternalPluginModule` (§4.4) and leave the identity out of its manifest.
- Read the identity from `context.plugin` in `activate` instead of repeating it, e.g. for a settings `moduleId`.
- If your module's `id` differed from `plugin.json`'s, anything keyed by the module's id (settings, `activeFile.metadata.<id>`) now uses `plugin.json`'s id.

### 11.3 Backend: the JDBC foundation and the SQL parser come from `queryengine.jdbc`

The built-in plugins `queryengine.runtime.jdbc-foundation` and `queryengine.runtime.sql-parser` are gone, and their classes are no longer on the shared class path. `queryengine.jdbc` exports them instead (§3.3.1):

- A backend plugin that uses `com.queryeer.backend.queryengine.jdbc.` or `com.queryeer.backend.queryengine.sql.parser.` classes must declare a dependency on `queryengine.jdbc`, e.g. `{ "id": "queryengine.jdbc", "version": "^0.20.0" }`. Without it, loading those classes fails with an error that names the plugin to depend on.
- A plugin that lists one of the removed ids as a dependency is skipped ("Missing dependency").
- Compile against the foundation and the parser with `provided` scope; don't bundle them.
- tree-sitter is no longer shared. The parser's API takes SQL text, not parse trees.

### 11.4 Stricter `plugin.json` validation in the backend

`dependencies` entries are either an id or `{ "id", "version" }` with an npm SemVer range (§3.3). The backend refuses a manifest with:

- the same dependency listed twice
- an object entry without an `id`
- a version range it can't parse
- an invalid `backend.exports` entry (§3.3.1)

A refused plugin is skipped, and the others still load. It is logged as an error and listed as failed, with the reason, in Observability (click the backend status in the status bar). A plugin is also skipped now when one of its dependencies was skipped, or when it is in a dependency cycle (including depending on itself).

### 11.5 JDBC drivers contributed by a plugin

A plugin's managed driver (`context.jdbcDrivers.registerDriver`, §7.12) is installed only after the user approves it. The host asks before the first install, and again when the plugin changes what it declares. A native companion's archive entry template must contain `{releaseVersion}`, and a driver class that another contribution already declares is refused.

---

## 12. Upgrading Plugins to 0.21.0

0.21.0 moves the payloadbuilder catalog API out of the shared layer, gives the SQL parser its own plugin, separates payloadbuilder from the JDBC engine, and adds optional dependencies. Frontend plugins are not affected.

### 12.1 The SQL parser comes from `queryengine.sql.parser`

The SQL parser (`com.queryeer.backend.queryengine.sql.parser.`) has its own built-in plugin, `queryengine.sql.parser`, which bundles it with tree-sitter and exports it (§3.3.1). `queryengine.jdbc` no longer exports it.

- A backend plugin that uses parser classes declares `queryengine.sql.parser`, e.g. `{ "id": "queryengine.sql.parser", "version": ">=0.21.0 <1.0.0" }`. Exports are not passed on, so depending on `queryengine.jdbc` is no longer enough. Without the dependency, loading a parser class fails with an error that names the plugin to depend on.
- A plugin that only uses the JDBC foundation needs no change.

### 12.2 The payloadbuilder catalog API comes from `queryengine.payloadbuilder`

The built-in plugin `queryengine.runtime.payloadbuilder-foundation` is gone, and with it `se.kuseman.payloadbuilder.api.` on the shared class path. `queryengine.payloadbuilder` bundles the foundation and exports `com.queryeer.backend.queryengine.payloadbuilder.` and `se.kuseman.payloadbuilder.api.`.

- A catalog plugin declares `queryengine.payloadbuilder`, required or optional (§3.3, §10.1). A plugin that already declares it needs no change.
- Keep compiling against `backend-lib-queryengine-payloadbuilder-foundation` with `provided` scope, and don't bundle `payloadbuilder-api`.

### 12.3 Payloadbuilder no longer depends on the JDBC engine

`queryengine.payloadbuilder` no longer depends on `queryengine.jdbc`. Its `jdbc` catalog moved to a built-in plugin of its own, `queryengine.payloadbuilder.jdbc`, which requires both and is skipped when either is missing.

- A plugin that needs both engines declares both: depending on payloadbuilder no longer brings the JDBC engine, or orders it first.
- A file that uses a catalog no loaded plugin provides now fails with "Catalog '…' (alias '…') is not available", instead of a generic unknown-alias error.
- `PayloadbuilderCatalogProviderRegistry.registerContributor` now throws for a catalogId that is already registered (ignoring case), for example `jdbc`, instead of ignoring the second contributor. Register from `activate`.

### 12.4 Optional dependencies and `require`

Frontend: `dependencies` entries can be `{ id, optional: true }`, and `context.isDependencyActive(id)` is new (§3.3.3). A plugin with a missing dependency, or one that throws in `activate`, no longer stops the app: it is skipped or marked failed, with a notification. `PluginContext` has the new member `isDependencyActive`, so a test that builds a whole `PluginContext` object needs it (`isDependencyActive: () => false`).

Backend:

New: `{ "id": ..., "optional": true }` in `dependencies`, `context.isDependencyActive(id)` to check one is in use (§3.3), and `DependencyExtension.whenDependencyActive(context, id, className, state)` to run the code that uses it, a `DependencyExtension` loaded only then (§3.3.2). Also new: `context.services().require(type)`, which returns a service or throws with what to check, instead of `get` and a null check. `PluginDescriptor.dependencies()` now lists required dependencies only; optional ones are in `optionalDependencies()`. A plugin that uses `isDependencyActive`, `DependencyExtension` or `require` needs Queryeer 0.21 or later.

`require` is a default method on `PluginServiceRegistry`. A test that mocks the registry with Mockito gets `null` from `require` with a plain mock; use `mock(PluginServiceRegistry.class, CALLS_REAL_METHODS)` and stub `get`, or stub `require` directly.

### 12.5 Migrating settings, copying secrets

New: `context.settings.setValue`, `readModuleValues` and `runOnce`, and `window.appShell.copySecret` (§7.7.1). A plugin that builds a whole `PluginContext` in its tests needs them in its `settings` mock, and a test that builds a whole `ShellApi` needs `copySecret`.

## 13. Upgrading Plugins to 0.22.0

Nothing a 0.21 plugin has to change, except a test that builds a whole `PluginContext` (below).

Frontend:

- **Completion, hover, parameter hints and diagnostics for a plugin's language** (§7.2.1, §7.2.2): `editorLanguages.registerCompletionProvider`, `registerHoverProvider`, `registerSignatureHelpProvider` and `registerDiagnosticsProvider`. A test that builds a whole `PluginContext` object needs them in `editorLanguages`.
- `TextDocument` has the new optional `fileId`, `CompletionItem` the new optional `insertTextFormat`, and `Hover.range` is optional.

Backend:

- **`DependencyExtension.whenDependencyActive` logs failures instead of throwing them** (§3.3.2). It no longer declares `throws Exception`. A `catch (Exception e)` around it still compiles; a catch of a specific checked exception (e.g. `IOException`) doesn't, because nothing in the `try` throws it any more. A plugin that needs Queryeer 0.22 or later can drop its own catch. A plugin that logs an error while activating now has it in its status: "Activated, with an error: …".
- **`PayloadbuilderCatalogSqlEditorServices.systemTables()`**: the completion, hover and symbols Queryeer's built-in catalogs use, for a plugin's catalog (§10.1). A plugin that calls it needs Queryeer 0.22 or later: it is called while editing, not at activation, so on 0.21 it fails then.
- **`PayloadbuilderCatalogProviderContributor.buildCatalogPatch` reports changed input properties by default** (§10.1), as it already did for a catalog without a provider. A contributor that relied on the empty default, and whose input properties a query can change, now has those changes shown in the file's catalog panel.

## 14. Upgrading Plugins to 0.23.0

Frontend:

- **An `async` provider can return `null` or `undefined` for "nothing"** (`ProviderResult`). In 0.22 only a provider that wasn't `async` could, so the `async` completion example in §7.2.1 didn't compile against 0.22's types. A plugin that supports 0.22 returns an empty result from an `async` provider instead: `{ suggestions: [] }` for completion, `{ contents: [] }` for a hover (shown as none).
- **`context.settings.copySecrets(value)`** copies a setting's secrets for a clone (§7.7). A settings editor that clones rows with secrets should use it instead of copying the `{ secretRef }`. A plugin that builds a whole `PluginContext` in its tests needs it in its `settings` mock.

## 15. Upgrading Plugins to 0.24.0

Nothing a 0.23 plugin has to change, unless it depends on the built-in SQL Server, SQLite or PostgreSQL dialect, or on payloadbuilder's built-in Elasticsearch, Kafka or MongoDB catalog (below).

**`frontend.apiVersion` and `backend.minJavaVersion` are enforced** (§2): a plugin whose range doesn't include the Queryeer it runs on, or that needs a newer Java, is skipped with the reason instead of failing when used. Check that the ranges in your `plugin.json` are the ones you mean.

Backend:

- **JDBC statements get a fetch size of 1000, and `JdbcDialect.beginStatement(connection, statement, sql)`** runs before each statement of a query. A dialect whose driver reads a whole result into memory unless the connection is set up for streaming does that there, and returns a `JdbcStatementScope` that undoes it once the statement's results are read (`end(false)` when it failed or was cancelled). PostgreSQL's driver streams only outside autocommit, so without it a large result runs the backend out of memory. The default does nothing. `end` must leave the connection as it found it even when it fails, since a session connection runs the file's later queries. Plan executors don't call it. Cancelling a query now also stops the executor's row loop, since pgJDBC ignores `Statement.cancel()` while it fetches a streamed result. Drivers that honour the fetch size, such as MariaDB Connector/J, now stream large results instead of reading them whole.
- **`PayloadbuilderCatalogProviderContributor.retryAfterFailure`** (§10.1): a catalog can run a failed query once more with changed input properties, e.g. the connection whose endpoint the query set. The default changes nothing.
- **The SQLite dialect is a plugin** (`com.queryeer.jdbc.sqlite`, from the plugins repository), no longer built in. The built-in plugin id `queryengine.jdbc.dialect.sqlite` is gone: depend on the plugin `com.queryeer.jdbc.sqlite` instead, or require the capability `queryengine.jdbc.dialect.sqlite`, which the plugin provides under the same name. A SQLite driver installed before 0.24 is handed to the plugin once its driver is approved, not downloaded again.
- **The PostgreSQL dialect is a plugin** (`com.queryeer.jdbc.postgres`), the same way: the built-in plugin id `queryengine.jdbc.dialect.postgres` is gone, the plugin provides the capability `queryengine.jdbc.dialect.postgres`, the dialect id stays `postgres`, and an installed pgJDBC is handed to the plugin once its driver is approved. Its query plans use the public `supportsQueryPlan` and `JdbcDialect.queryPlanExecutor()`.
- **The SQL Server dialect is a plugin** (`com.queryeer.jdbc.sqlserver`), the same way: the built-in plugin id `queryengine.jdbc.dialect.sqlserver` is gone, the plugin provides the capability `queryengine.jdbc.dialect.sqlserver`, and the dialect id stays `sqlserver`. With it, core has no built-in drivers: the user approves every driver, and an installed mssql-jdbc, with its native authentication library, is handed to the plugin once its driver is approved. Its plan XML setting moved to the plugin's settings (`com.queryeer.jdbc.sqlserver.planXmlOutput`), which copies a saved value once.
- **`runtime.shared` applies to installed plugins** (§2), not only to built-in ones: parent-first package prefixes, and native libraries to preload. It is how the SQL Server plugin's Windows authentication binds its DLL to the one shared copy of the driver.
- **JDBC connections are a documented setting** (§7.12.1, "JDBC connections"): a plugin can create one with `context.settings`, as the SQLite plugin does for an opened database file, until `@queryeer/jdbc-api` has a connections API.
- **The JDBC engine's `jdbc.file.probe` action is gone.** It told whether a file was a SQLite database, and nothing called it.

Frontend:

- **`context.expressions.registerNamespace`** (§7.4) adds functions for when-expressions and action templates, `fn.<namespace>.<name>`. `fn.sqlserver.identifier` stays Queryeer's, for the actions users made from the SQL Server templates while they were built in.
- **A query can fail with the code `BACKEND_RESTARTED`** (`BackendErrorCode`): the backend stopped while it ran, and Queryeer reports the failure in its place. A plugin that switches over the codes exhaustively has one more to handle.

Payloadbuilder:

- **The Elasticsearch, Kafka and MongoDB catalogs are plugins only** (`com.queryeer.elasticsearch`, `com.queryeer.kafka`, `com.queryeer.mongodb`). Since 0.21 each plugin replaced the built-in catalog with the same id; now core no longer ships them, with their connection settings (`core.queryengine.payloadbuilder.{elasticsearch,kafka,mongodb}`), the payloadbuilder actions `payloadbuilder.es.listIndices` and `payloadbuilder.kafka.listTopics`, or the `payloadbuilder-catalog-es`, `-kafka` and `-mongodb` jars. The built-in catalogs left are `filesystem` and `http`, and `jdbc` from `queryengine.payloadbuilder.jdbc`. Files keep their catalog ids. The Elasticsearch plugin copies the old connections once; Kafka's and MongoDB's are picked again.
- **A password set by a query** (`use es.authpassword = '...'`) reaches the Elasticsearch catalog and the Kafka catalog's schema registry, in plugins that bundle payloadbuilder 1.18 or later. Before, their password lookup ignored the string type a query's `use` stores.

## 16. Upgrading Plugins to 0.25.0

Nothing a 0.24 plugin has to change. A plugin that builds a whole `PluginContext` in its tests needs the new members below in its mocks.

Manifest:

- **`categories`** (§2): what kind of plugin it is, `queryengine`, `jdbc-dialect`, `payloadbuilder-catalog`, `output`, `editor`, `tool` or `theme`, the first being the main one. The Plugin Manager and the About dialog group plugins by it; a plugin without it is listed under Other. Queryeer 0.24 ignores the field.

Frontend:

- **`context.queryEngines.readLargeValue(ref)`** (§7.8) reads the full value of a cell over the backend's inline limit, which grids and table context menu items get only as a preview.
- **`context.settings.storeSecret(plaintext)`** (§7.7) stores a password the plugin already has, and returns the `{ secretRef }` for its setting.
- **`@outline-pattern` sections apply to every text type** (§7.10), a plugin's included, and a pattern can contain escaped slashes (`/\/\/##\s*(.*)/`). `outline.hasProvider` is true for a type with only supplementary providers, so for every type with content category `"text"`.
- **File → New offers query files** (types a query engine registered) and the types passed to `registerPreferredNewFileMimeType`; other creatable types only once the user turns them on in Settings → Files → Mimetype (MIME Types). A plugin type that should be offered without being a query file registers itself as preferred.
- **A query that returns no rows but a warning or an error message shows the Text output**, as a failed query does. An engine that reports why a read found nothing (a missing collection, say) as a `warning` gets it seen.

Methods a 0.25 plugin uses don't exist on 0.24: a plugin whose `frontend.apiVersion` also allows 0.24 checks for them before calling.

## 17. Upgrading Plugins to 0.26.0

Frontend:

- **The welcome page has sections.** `LayoutWelcomeContribution` takes an optional `section`: `start` (new and open), `recent`, `connect` (setting up a connection), `plugins` or `learn`. An entry goes in its section by `order`; one without a section is a card below them, as before. Render `null` when there is nothing to show, e.g. a `connect` entry once the plugin's engine has a connection: a section whose entries all render nothing is left out. Render an element otherwise (text on its own counts as nothing). A button with the class `welcome-link`, a codicon (`<span class="codicon codicon-database" />`), a label and an optional `<span class="welcome-link-hint">` looks like core's entries.

  ```tsx
  context.layout.registerWelcome({
    id: "com.example.mongodb.welcome.connect",
    section: "connect",
    order: 20,
    render: () => <MongoConnectWelcome />   // null while a connection exists
  });
  ```

  Queryeer 0.25 ignores `section` and shows the entry as a card, an empty one when it renders `null`, and without the `welcome-link` style.

- **Time series dashboards** (§7.17): `context.timeseries.registerDashboard(kind, factory)` and `openDashboard(kind, params)` open a live dashboard of line charts, stat tiles and tables in a tab, polled from your `sample` function; `context.components.TimeSeriesChart` draws a chart in your own view. A plugin that also runs on 0.25 checks that `context.timeseries` exists.
- **Tab icons:** a `layout.registerTabHeaderStyle` contribution can return `icon`, which replaces the icon of the tab's MIME type.
- **`invoke` takes a `signal`** (`PluginBackendInvokeOptions.signal`): the call rejects at once with code `ABORTED` when it aborts. The backend action isn't cancelled.
- **`isBackendNotReadyError(error)`** (`@queryeer/api/backend`): recognises the error `invoke` rejects with while the backend starts, by its code `BACKEND_NOT_READY`. `instanceof BackendNotReadyError` is false in a plugin, whose bundle has its own copy of the class.
- **A level's status has `lastCrawl`** (§5.5.2): whether the level's own last crawl failed, which `state` can't tell when the connection is paused or unhealthy.

Both:

- **Metadata cache** (§5.5.2): a plugin with a structure to browse and complete can hand its crawling to core, which keeps the cache fresh, shows it in the Metadata panel, and serves it to the frontend through the `metadata.*` actions and `context.metadataCache.onChanged`. The `metadata.` action prefix is now reserved: a plugin that registers such an action fails to activate on 0.26, so rename it.
- **`backend.apiVersion`** (§2): the backend's range on Queryeer's version, checked like `frontend.apiVersion`. Declare both as `>=0.<minor>.0 <1.0.0`, not `^0.<minor>.0`, which skips the plugin on the next minor version.

## 18. Upgrading Plugins to 0.27.0

Frontend:

- **Services between plugins** (§3.3.4): `context.services` with `provide`, `get` and `require`, and `serviceKey<T>(id)`. The JDBC and payloadbuilder engines offer `JDBC_SERVICE` (`@queryeer/jdbc-api`) and `PAYLOADBUILDER_SERVICE` (`@queryeer/payloadbuilder-api`).
- **Deprecated:** `context.jdbcDialects`, `context.jdbcTreeActions`, `context.jdbcTreeContextMenu` and `context.payloadbuilderCatalog`. They still work in 0.27, on the same registries as the services. Since 0.28 they are no longer in the `PluginContext` type; they keep working at runtime, through the services and with a warning in the Console panel, until a later release (1.0 at the latest). Move to the services:

  | Before | Since 0.27 |
  |--------|------------|
  | `context.jdbcDialects` | `context.services.require(JDBC_SERVICE).dialects` |
  | `context.jdbcTreeActions` | `context.services.require(JDBC_SERVICE).treeActions` |
  | `context.jdbcTreeContextMenu` | `context.services.require(JDBC_SERVICE).treeContextMenu` |
  | `isDependencyActive("core.queryengine.payloadbuilder")` and `context.payloadbuilderCatalog` | `context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs` |

  `context.jdbcDrivers` stays, and gains the driver-state members `getDriverState`, `subscribeToDriverStates`, `offerInstall`, `installDriver`, `restartBackend` and `openDriverSettings` (§7.12). A plugin that uses `context.services` or these members needs Queryeer 0.27: declare `>=0.27.0 <1.0.0` as its `frontend.apiVersion`.
- **Query plans for any engine** (§7.8): `context.queryEngines.registerQueryPlanSupport(engineId, { supportsQueryPlan, subscribe? })`. Estimated Plan and Actual Plan are core's now, for every engine that registers it; JDBC dialects still turn them on with `supportsQueryPlan`. Their command ids changed from `core.queryengine.jdbc.showEstimatedPlan` and `core.queryengine.jdbc.toggleActualPlan` to `core.queryengine.showEstimatedPlan` and `core.queryengine.toggleActualPlan`.
- **The command context** (§7.4): `context.commands.getContext()`, `onContextChanged(listener)` and `createContextScope(id)`, so a plugin's view can put its selection in the context, and `context.expressions.evaluateWhen(expression, values?)` and `renderTemplate(template, values?)` to evaluate against it.
- **Components and more for a plugin's own views and settings:** `context.components.WhenExpressionEditor` and `InlineCodeEditor` (§7.7), `context.components.ContextMenu` (§7.5), `context.components.GraphHandle` and `context.graphs.setGraph` (§7.18), `context.components.Combobox` (§7.7), `context.queryEngines.getOutputs()` (§7.8), and `context.log` (§7.11).
- **The user's JDBC connections** (§3.3.4): `JDBC_SERVICE.connections.list()` gives each connection's `connectionId`, `title`, `dialectId` and `enabled`, without credentials, and `listDatabases(connectionId)` its databases, e.g. for a catalog panel that picks a connection.
- **Table action templates** (§7.12.2): `context.tableActions.registerTemplate(template)`, like `symbolActions`.
- **Removed:** `flowMappingFields` on a payloadbuilder catalog contribution, and the `PayloadbuilderCatalogFlowMappingField` type. Only Queryeer's flow editor read them, and its payloadbuilder and JDBC node types are gone until flow is reworked. Delete the field.
- **Smaller additions:** `context.backend.getState()` and `onStateChanged(listener)` (§5.5.1), `context.quickcommand.open(query?, { when? })` (§7.9), `outputId`, `format`, `engineId` and `engineState` on `queryEngines.execute`, and `queryEngines.executeAndCollect` (§7.8).
- **Tests:** `PluginContext` has the new member `services`, so a test that builds a whole `PluginContext` object needs it, e.g. `services: { provide: () => ({ dispose: () => undefined }), get: () => undefined, require: () => { throw new Error("no services"); } }`. A fake `jdbcDrivers` needs the six new members too, a fake `queryEngines` needs `registerQueryPlanSupport`, `executeAndCollect` and `getOutputs`, a fake `components` needs `WhenExpressionEditor`, `InlineCodeEditor`, `ContextMenu`, `GraphHandle` and `Combobox`, a whole `PluginContext` needs `graphs` and `tableActions`, a fake `JdbcService` needs `connections`, a whole `PluginContext` needs `log`, a fake `backend` needs `getState` and `onStateChanged`, a fake `quickcommand` needs `open`, a fake `commands` needs `getContext`, `onContextChanged` and `createContextScope`, and a fake `expressions` needs `evaluateWhen` and `renderTemplate`.
- **Settings:** the Database Drivers settings moved from the JDBC plugin's settings module to core's `core.jdbcdrivers`. The update check is now `core.jdbcdrivers.updateCheck.enabled`; a saved value is moved once at startup.

Backend:

- **Allowed column values** (since 0.27): a JDBC dialect's deep schema resolver adds the values a column accepts, e.g. from a check constraint or an enum type, with `JdbcAllowedValues.put(attributes, source, values)` (`backend-lib-queryengine-jdbc-foundation`). The editor completes them as predicate values (`WHERE status = |`) and lists them in the column's hover.
- **Value completion for a Payloadbuilder catalog** (since 0.27): `PayloadbuilderCatalogSqlEditorServices.completeValues(request)` completes a value compared with a column of the catalog; the default completes nothing. `JdbcSqlEditorServices.completeValues` is the same for a JDBC dialect. See BACKEND_PROTOCOL.md for the completion slots.

## 19. Upgrading Plugins to 0.28.0

Frontend:

- **Comparing query plans** (§7.8): `compare` on `registerQueryPlanSupport`, a `QueryPlanCompareSupport` or a function of the run, with `metrics` and `matchKey`; a JDBC dialect sets `queryPlanCompare` on its contribution (§7.12). Optional: without it core still compares the plans.
- **Buttons, dropdowns and text fields** (§7.7): `context.components.Button`, `Select` and `TextField`, the host's look in every view. A plain `<button>` or `<select>` still works, but has the browser's look. Catalog plugins that borrowed the class names `payloadbuilder-catalog-input`, `-select` and `-button` keep a look like the components' for now; switch them to the components, since host class names are no API.
- **The file's database:** a query engine that lets the user pick a database for a file sets it under `FILE_DATABASE_METADATA_KEY` (`"core.queryengine.database"`, from `@queryeer/api`) in the file's metadata. Queryeer passes it as `database` to the engine's `sql.complete`, `sql.hover` and `sql.symbolAtPosition` actions; `fileDatabase(file)` reads it. Before 0.28 core read JDBC's own key (`core.queryengine.jdbc.database`), which JDBC still writes for `when` expressions.
- **Accent colours** (§7.1): a tab header style returns `accentColor`, e.g. its connection's colour, and Queryeer draws it as a bar on the tab and on the file's row in the explorer. Before 0.28 a style set the host's class `tab-accent` and the inline style `--tab-accent-color`; that still works, in the explorer too. A plugin with its own class and variable (MongoDB's `qmongo-tab-accent` up to 0.5) colours only its tabs: switch to `accentColor`. `layout.listTabHeaderStyles()` lists the styles, as the explorer uses them.
- **The query engines' plugin ids:** the JDBC and Payloadbuilder engines are leaving Queryeer for their own plugins, whose ids are `queryengine.jdbc` and `queryengine.payloadbuilder`, as their backends' already are. Declare those in the frontend `dependencies` (and `isDependencyActive`); they also find the engines while they are still built in. The old ids (`core.queryengine.jdbc`, `core.queryengine.payloadbuilder`, and `.payloadbuilder.jdbc`, `.filesystem`, `.http`) keep working through the 0.x series; once the engines are plugins (0.29) each one gives a warning in Observability. The engines' settings module ids, metadata keys and the `jdbc` engine id don't change.
- **Driver folder:** `context.jdbcDrivers.openSharedDriverFolder?.()` opens `libShared/`, where users place drivers by hand, in the file manager. Optional on the type, so fakes of the registry don't need it.
- **Developer folders:** a developer folder can use a `queryengine.*` id; only `core.*` and the built-in backend plugins' own ids are refused.
- **The engines' types and context members** (the first step of the engines becoming plugins): the JDBC and payloadbuilder types are defined in `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api`, no longer in `@queryeer/api` (`@queryeer/api/queryengine/Jdbc*` except `JdbcDriverExtension`, `Payloadbuilder*`, `@queryeer/api/settings/TreeAction*`). Import them from the packages, as they recommended since 0.24. `context.jdbcDialects`, `jdbcTreeActions`, `jdbcTreeContextMenu` and `payloadbuilderCatalog` left the `PluginContext` type: use the engines' services (§18's table). At runtime they still work for plugins built against an older API, through the services, so only with a dependency on the engine; each warns once in the Console panel.
- **Tests:** a fake `components` needs `Button`, `Select` and `TextField`; a fake `PluginContext` no longer has the four engine members. A fake `window.appShell` that must be a whole `ShellApi` needs `appendQueryHistory`, `listQueryHistory`, `getQueryHistoryPlans`, `removeQueryHistory`, `clearQueryHistory` and `configureQueryHistory`.

Backend:

- **Test kit** (§8.5): `backend-testkit`, in test scope, has `TestPayloadMapper` and `InMemoryLargeValueStore`, so a plugin's tests no longer need Queryeer's unpublished classes.
- **Statement totals of a plan** (since 0.28): `GraphDocument.properties`, e.g. a group with id `statement` and `cpuMs`, `elapsedMs`, `logicalReads`, `memoryGrantKb`. Compare Query Plans shows them above the two plans. Optional; the six-argument constructor stays.

## 20. Upgrading Plugins to 0.29.0

0.29 changes no API: it is the first app built on the 0.28.0 libraries, and the JDBC, Payloadbuilder and SQL parser engines are plugins in it, released from [`kuseman/queryeer-desktop-plugins`](https://github.com/kuseman/queryeer-desktop-plugins). What that means for a plugin that builds on them:

- **Declare the engines' plugin ids**, frontend and backend: `queryengine.jdbc`, `queryengine.payloadbuilder` and `queryengine.sql.parser`, in `plugin.json`'s `dependencies` with a range such as `>=0.28.0 <1.0.0`, and in the frontend manifest's `dependencies` and `isDependencyActive`. The old frontend ids (`core.queryengine.jdbc`, `core.queryengine.payloadbuilder`, and `.payloadbuilder.jdbc`, `.filesystem`, `.http`) still work through the 0.x series, each with a warning in Observability that names the id to declare instead.
- **An engine can be missing.** Users can disable or uninstall an engine like any plugin, and an engine they uninstall stays uninstalled when Queryeer updates. A plugin that requires one is then skipped with the reason in Observability, so make it a required dependency when the plugin is nothing without it (a JDBC dialect), and an optional one when the plugin has features of its own (§3.3.2, §3.3.3). Safe mode loads no engines either, since it loads only Queryeer's own plugins.
- **The catalog checks dependencies.** A plugin from the catalog installs or updates only when the plugins it requires are installed and enabled, in a version its range accepts.
- **The engines' libraries follow the engines.** `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` on npm, and `backend-lib-queryengine-jdbc-foundation`, `-payloadbuilder-foundation` and `-sql-parser` on Maven Central, are released with their engine plugin, under its version, and only when they changed, so their versions have gaps: with the engines at 0.28.1, the SQL parser library is at 0.28.1 too, while the JDBC and Payloadbuilder libraries and npm packages stayed at 0.28.0. Depend on a range, e.g. `^0.28.0` on npm, or the version you need on Maven, in `provided` scope: the engine plugin supplies the classes at runtime. Core's own libraries (`@queryeer/api`, `backend-api`, `backend-contract`, `backend-testkit`) keep Queryeer's version.
- **Query plans for a file without a connection** (§7.8): Estimated Plan, Actual Plan and Compare Plans ask the engine that owns the file's MIME type when the file isn't bound to an engine yet, as running it does, so `registerQueryPlanSupport`'s `supportsQueryPlan` is called for such files too.
- **Combobox keys** (§7.7): Page Down and Page Up move the highlight a page; no change to its props.

## Reference: Example Plugins

The [`plugins-examples/`](./plugins-examples/) directory in this repository contains complete, working example plugins:

| Example | Type | Build | Key Concepts |
|---------|------|-------|-------------|
| `hello-world-panel` | Frontend-only | `npm install && npm run package` → `dist/` | View registration, command, tooltip |
| `custom-editor` | Frontend-only | `npm install && npm run package` → `dist/` | MIME type, custom editor, context menu, outline, icons |
| `csv-exporter` | Frontend-only | `npm install && npm run package` → `dist/` | Table output context menu |
| `metadata-cache` | Full-stack | `npm install && npm run package` (builds frontend + backend) → `dist/` | `MetadataCrawler` with failing, slow, vault-locked, truncated and vanishing connections; a view using `metadata.snapshot`, `metadata.find` and `onChanged` |

Each example's `npm run package` produces `dist/<plugin-folder>/` — copy that subfolder to Queryeer's managed plugins directory and restart Queryeer.

Refer to each example's source code and inline comments for detailed implementation guidance.

For JDBC dialects and payloadbuilder catalogs, the released plugins in [`kuseman/queryeer-desktop-plugins`](https://github.com/kuseman/queryeer-desktop-plugins) are the examples: `plugins/sqlite` is the smallest dialect; `plugins/kafka`, `plugins/elasticsearch` and `plugins/mongodb` are catalogs. The engines themselves are there too (`plugins/jdbc`, `plugins/payloadbuilder`).
