# Queryeer Desktop

Electron + React + TypeScript desktop shell for Queryeer. In development it starts the Java backend from the repository using the dev backend transport.

## Prerequisites

- Node.js 24.22.1+ (`engines` in `packages/app/package.json`; CI uses the same version)
- Java 25 compatible JDK on `PATH`
- Run `npm install` once in this folder

## Daily Development

```bash
npm run dev
```

The app starts Electron and launches the Java backend when needed. On first backend startup per Electron session, Maven prepares the Java backend's classpath. The backend process itself is then launched directly with `java`.

Core has no built-in backend plugins since 0.28. The query engines are plugins from `kuseman/queryeer-desktop-plugins`: in development, build them there and load them with `QUERYEER_DEV_PLUGINS` (see `DEVELOPMENT-PLUGIN.md`), or install them from the plugin catalog.

## User Data

Electron's user-data directory is passed to the backend as `QUERYEER_APP_DIR`. Backend runtime files should appear there, including:

- `libNative/`
- `libShared/`
- `jdbc-schema-cache/`

The JDBC drivers of dialect plugins such as SQL Server, PostgreSQL and SQLite can be installed from **Settings > Query Engine > JDBC > JDBC Drivers**. Queryeer stores managed drivers in `libShared/`; activating a driver change restarts only the Java backend.

If a file like `jdbc-schema-cache/` appears in the repository root, that usually means backend app-dir propagation regressed.

## Commands

```bash
npm run typecheck
npm run lint
npm run build
npm run test:integration
npm run dist:dir
```

For backend-only verification, run from the repository root:

```bash
./mvnw -f queryeer-backend/pom.xml clean verify
```
