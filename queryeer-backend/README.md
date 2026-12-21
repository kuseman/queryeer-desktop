# Queryeer Backend

Standalone Java backend reactor for Queryeer Desktop.

## Modules

- `backend-api`: plugin SPI and injected service interfaces
- `backend-contract`: protocol DTOs/envelopes
- `backend-core`: plugin runtime and startup validation
- `backend-testkit`: published test support for backend plugins (`TestPayloadMapper`, `InMemoryLargeValueStore`), so a plugin's tests don't need `backend-core`
- `backend-transport-stdio`: stdio protocol adapter scaffold
- `backend-runner`: executable bootstrap/wiring

The query engines (JDBC, payloadbuilder and the SQL parser) and their libraries are plugins in the plugins repository (`kuseman/queryeer-desktop-plugins`) since 0.28; installers bundle them from the plugin catalog.

## Build

From repository root:

```bash
./mvnw -f queryeer-backend/pom.xml clean verify
```

Prepare the development backend runner without tests:

```bash
./mvnw -f queryeer-backend/pom.xml -pl backend-runner -am -DskipTests=true -DcheckstyleSkip=true install
```

The desktop dev transport normally runs that preparation automatically, then starts the backend directly with `java` using `backend-runner/target/classes` plus `backend-runner/target/queryeer-runner-classpath.txt`.

Run backend runner manually after preparation:

```bash
java -cp "queryeer-backend/backend-runner/target/classes:<contents of queryeer-backend/backend-runner/target/queryeer-runner-classpath.txt>" com.queryeer.backend.runner.BackendRunnerApp
```

Use `;` instead of `:` as the classpath separator on Windows.

## External plugin packaging note

- Runner uses manifest-first discovery (`plugin.json`) from plugin folders and `.zip` sources.
- Backend and frontend targets can be declared under one plugin identity in a single manifest.
- For local dev probe package, staged backend jars should exist in `plugins/dev-query-probe/lib`.
- Core has no built-in backend plugins since 0.28: the runner still reads a `plugins/builtin` folder (staged by release packaging), and an empty or missing one is fine.
- The query engines are plugins with `queryengine.*` ids (`queryengine.jdbc`, `queryengine.payloadbuilder`, `queryengine.sql.parser`), installed or bundled like any other plugin.

## Backend plugin factory injection

- Backend plugins can be loaded through either `backend.entrypointClass` (legacy path) or `backend.factoryClass` (recommended for plugin-local IoC).
- `backend.factoryClass` must implement `com.queryeer.backend.api.BackendPluginFactory` and receives `PluginHostServices` from `backend-api`.
- Only `backend-api` interfaces are passed across the host/plugin classloader boundary.

Example `plugin.json` backend section:

```json
{
  "backend": {
    "factoryClass": "com.example.plugin.ExampleBackendPluginFactory"
  }
}
```
