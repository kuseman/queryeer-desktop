# Queryeer

[![Desktop CI](https://github.com/kuseman/queryeer-desktop/actions/workflows/queryeer-desktop-ci.yml/badge.svg)](https://github.com/kuseman/queryeer-desktop/actions/workflows/queryeer-desktop-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Latest release](https://img.shields.io/github/v/release/kuseman/queryeer-desktop)](https://github.com/kuseman/queryeer-desktop/releases/latest)

**Queryeer** is a free, open-source desktop query tool for Windows, macOS and Linux. Query SQL Server, PostgreSQL, MySQL and MariaDB, SQLite, MongoDB, Elasticsearch and Kafka from one app, or across them in a single query with [Payloadbuilder](https://github.com/kuseman/payloadbuilder).

> Queryeer is in active development. Expect frequent releases and the occasional breaking change.

> ![Queryeer](documentation/screenshots/hero.png)

## Download

Get the installer for your platform from the [latest release](https://github.com/kuseman/queryeer-desktop/releases/latest). Its plugins update from Tools → Plugins without a new Queryeer.

> **macOS:** the app isn't signed yet and needs a one-time Gatekeeper bypass; see [MACOS.md](MACOS.md).

---

## Features

### Query editor
Write SQL and Payloadbuilder queries in a Monaco editor (the editor of VS Code), with syntax highlighting, completion and hover information.

> ![SQL Editor](documentation/screenshots/sql-editor.png)

### Databases
Connect to SQL Server, PostgreSQL, MySQL and MariaDB, SQLite and H2, or any database with a JDBC driver. Browse schemas (tables, columns, indexes, procedures) in the navigation tree, with completion and features specific to each database. Queryeer doesn't ship drivers: a connection without its driver says so and opens the driver's download page and the folder to put it in.

- SQL Server: Windows authentication, and query plans as graphs.
- PostgreSQL: query plans as graphs.
- MongoDB: its own query editor, and a live dashboard of the server's vital signs.

> ![Navigation Tree](documentation/screenshots/jdbc-tree.png)

### Cross-source queries with [Payloadbuilder](https://github.com/kuseman/payloadbuilder)
Join JDBC databases, Elasticsearch indices, Kafka topics, MongoDB collections, HTTP APIs and files in one query. Catalogs in the sidebar set each source's connection, and `use` statements in the query can change them.

> ![Payloadbuilder](documentation/screenshots/payloadbuilder.png)

### Results
Results show in a fast data grid ([Glide Data Grid](https://glideapps.github.io/glide-data-grid/)) that handles large result sets. Copy cells with or without headers, or send the output to text or a file instead.

> ![Results Grid](documentation/screenshots/results-grid.png)

### Query plans
Show a query's estimated or actual plan as an interactive graph, with each operator's cost, rows and warnings.

> ![Query Plan](documentation/screenshots/query-plan.png)

### Compare query plans
Run a query, change it (an index, a hint), run it again and compare the two plans side by side. Operators that changed are highlighted with their biggest change, e.g. "500× less actual rows", under the totals of both runs, such as CPU time and logical reads.

> ![Compare Query Plans](documentation/screenshots/compare-plans.png)

### Query history
Tools → Query History lists the queries you ran, with their connection, duration, rows, outcome and plans. Go back to a run's file, reopen its SQL, or compare the plans of two runs. The history stays on your computer.

> ![Query History](documentation/screenshots/query-history.png)

### And more
- **A VS Code-like workspace:** resizable sidebars and panels, tabs, a command palette, and the layout kept between sessions.
- **AI assistant** for writing queries and exploring schemas, with the provider, model and endpoint of your choice.
- **Encrypted vault:** passwords, tokens and API keys are stored encrypted (AES-GCM) behind a master password, optionally kept in the OS's secure storage. See the [Security & Vault Guide](documentation/SECURITY_README.md).
- **Themes:** built-in themes, theme files of your own, or a theme made in the theme studio.

---

## Plugins

Everything that talks to a database is a plugin: the JDBC and Payloadbuilder query engines, each database's dialect, and the Elasticsearch, Kafka and MongoDB catalogs. They live in their own repository, **[queryeer-desktop-plugins](https://github.com/kuseman/queryeer-desktop-plugins)**, and are released on their own, so a fix or a new feature for a database doesn't wait for a Queryeer release.

Queryeer's installer includes the verified plugins, and Tools → Plugins installs, updates, disables and removes them. Plugins have a TypeScript frontend and an optional Java backend; to write one, see the [plugin guide](DEVELOPMENT-PLUGIN.md).

| Plugin | What it adds |
|---|---|
| JDBC Query Engine | SQL against any JDBC database: the database tree, schema diagrams, H2 and generic connections, Payloadbuilder's jdbc catalog |
| Payloadbuilder Query Engine | Payloadbuilder queries across sources; file and HTTP catalogs |
| SQL Parser | Tree-sitter SQL parsing for the query engines |
| SQL Server | Dialect, query plans, Windows authentication |
| PostgreSQL | Dialect, query plans |
| MySQL and MariaDB | Dialect |
| SQLite | Dialect |
| MongoDB | Query engine, editor and server dashboard; Payloadbuilder catalog |
| Elasticsearch | Connections and Payloadbuilder catalog |
| Kafka | Connections and Payloadbuilder catalog |

---

## Building from source

Prerequisites: [Node.js](https://nodejs.org/) 20+ and a Java 25 JDK on `PATH`.

```bash
git clone https://github.com/kuseman/queryeer-desktop.git
cd queryeer-desktop
npm install
npm run dev
```

A development build has no query engines of its own: install them from Tools → Plugins, or point it at a plugins checkout as described in **[DEVELOPMENT.md](DEVELOPMENT.md)**, which also covers the architecture and contributing code.

---

## Documentation

- [Development guide](DEVELOPMENT.md)
- [Plugin guide](DEVELOPMENT-PLUGIN.md)
- [Architecture decisions and specs](documentation/)
- [Backend protocol](documentation/BACKEND_PROTOCOL.md)
- [Security & Vault Guide](documentation/SECURITY_README.md)
- [macOS Gatekeeper Guide](MACOS.md)

## Contributing

Contributions are welcome. Report bugs and suggest features in [GitHub Issues](https://github.com/kuseman/queryeer-desktop/issues); plugin issues go to the [plugins repository](https://github.com/kuseman/queryeer-desktop-plugins/issues). For code changes, open a pull request with a focused change and a clear description of the problem and the solution.

## License

[MIT](LICENSE)
