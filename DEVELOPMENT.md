# Queryeer Desktop

[![Desktop CI](https://github.com/kuseman/queryeer-desktop/actions/workflows/queryeer-desktop-ci.yml/badge.svg)](https://github.com/kuseman/queryeer-desktop/actions/workflows/queryeer-desktop-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Monorepo containing the Queryeer Desktop Electron shell and the Java backend runtime.

## Current Status

| Check | Status |
|-------|--------|
| Desktop Build | ![Build](https://img.shields.io/badge/build-passing-brightgreen) |
| Desktop Tests | ![Tests](https://img.shields.io/badge/tests-passing-brightgreen) |
| Backend Verify | ![Backend](https://img.shields.io/badge/backend-verified-brightgreen) |

## Repositories

| Module | Description |
|--------|-------------|
| `queryeer-desktop/` | Electron + React + TypeScript desktop shell |
| `queryeer-backend/` | Java backend reactor |
| `plugins/builtin/` | Development manifests for builtin backend plugins |

## Development

### Prerequisites

- Node.js 24.22.1+ (`engines` in `queryeer-desktop/packages/app/package.json`; CI uses the same version)
- Java 25 compatible JDK on `PATH`
- Maven wrapper from the repository root of `queryeer-backend/` (`mvnw` / `mvnw.cmd`)

### First Setup

```bash
cd queryeer-desktop
npm install
```

### Run The App

From `queryeer-desktop/`:

```bash
npm run dev
```

In development, the Electron main process starts the Java backend on demand. The first backend startup in an Electron session runs a Maven prepare step that compiles the backend runner and builtin backend plugins, generates classpath files, and installs required reactor artifacts into the local Maven repository. After that preparation, the backend is launched directly with `java`, not through `mvn exec:java`.

The development backend uses the same manifest-based plugin discovery model as production:

- Builtin backend plugin manifests live in `plugins/builtin/<pluginId>/plugin.json`.
- Dev manifests point at backend module `target/classes` for fast iteration.
- Dev manifests read Maven-generated `target/queryeer-plugin-deps.txt` files for dependency jars.
- The runner discovers builtin plugins from those manifests instead of hardcoded plugin lists.

This means that a normal `npm run dev` is usually enough. If Java compilation fails during startup, fix the backend error and restart `npm run dev`.

### App Data And Native Libraries

The backend receives Electron's user-data directory as `QUERYEER_APP_DIR` / `queryeer.app.dir`. Runtime data and user-provided native/shared libraries live there, not in the repository root:

- `plugins/` for per-user external plugins
- `libNative/` for native libraries such as `mssql-jdbc_auth-*.dll`
- `libShared/` for shared runtime jars such as JDBC drivers when supplied outside development dependencies

Dialect plugins such as SQL Server, PostgreSQL, SQLite and MySQL do not package their JDBC drivers. The desktop driver manager downloads verified Maven Central artifacts into `libShared/`, stages replacements while Java is running, and applies them before startup or during a controlled backend-only restart. See `documentation/JDBC_DRIVER_MANAGEMENT.md`.

During repository development, builtin plugin manifests are still loaded from repo `plugins/builtin` as a fallback. This keeps plugin loading production-like while keeping user data out of the repository.

### Backend Commands

Run the full backend verification from the repository root:

```bash
./mvnw -f queryeer-backend/pom.xml clean verify
```

Fast backend preparation without tests/checkstyle:

```bash
./mvnw -f pom.xml -DskipTests=true -DcheckstyleSkip=true install
```

On PowerShell, prefer `-DcheckstyleSkip=true` to avoid quoting dotted Maven properties. If using Maven's native checkstyle property, quote it:

```powershell
.\mvnw.cmd -f queryeer-backend/pom.xml '-Dcheckstyle.skip=true' validate
```

### Platform Keybinding Conventions

This application runs on Windows, Linux, and macOS. Keyboard shortcuts must handle the macOS `Cmd` key correctly.

**Rules:**

1. Use `CmdOrCtrl` in all keybinding registrations. Never use `Ctrl` or `Cmd` alone:
   - `key: "CmdOrCtrl+S"` — correct (resolves to `Cmd+S` on macOS, `Ctrl+S` elsewhere)
   - `key: "Ctrl+S"` — wrong (broken on macOS)
   - `key: "Cmd+S"` — wrong (broken on Windows/Linux)

   The `normalizeKeybindingKey()` function in `src/plugins/core.commands/keybinding-resolver.ts` resolves `CmdOrCtrl` per platform. In `DEV` mode, the extension registry warns when a keybinding uses raw `Ctrl` or `Cmd`.

2. When handling keyboard events directly in DOM event handlers, use `isPrimaryModifier()` from `src/shared/platform-utils.ts` instead of checking `ctrlKey` or `metaKey` individually:
   ```typescript
   import { isPrimaryModifier } from "../../shared/platform-utils";
   // Instead of: if (event.ctrlKey || event.metaKey)
   if (isPrimaryModifier(event)) { ... }
   ```

3. Already-existing patterns like `const primaryModifier = e.ctrlKey || e.metaKey` are being migrated to `isPrimaryModifier(e)`.

4. Tests that simulate shortcuts with `ctrlKey: true` should also add a `metaKey: true` variant to validate macOS behaviour.

### Desktop Commands

From `queryeer-desktop/`:

```bash
npm run typecheck
npm run lint
npm run build
npm run test:integration
```

### Adding a New Backend Plugin

When scaffolding a new backend plugin, the following files/registrations are required beyond the Maven module itself:

1. **Backend module `src/dist/plugin.json`** — Production manifest template (Maven-filtered)
2. **Dev manifest** `plugins/builtin/<pluginId>/plugin.json` — Points at `target/classes` + deps
3. **Desktop plugin files** under `src/plugins/<pluginId>/` — `module.ts`, `plugin.tsx`, `ConnectionForm.tsx`
4. **Parent `queryeer-backend/pom.xml`** — Add `<module>` to the modules list
5. **`pom.xml` plugin id + central publish skip** — In the new module's pom, set `<queryeer.plugin.id>` so it ships as a builtin plugin, and `<skipPublishing>true</skipPublishing>` so the `central-publishing-maven-plugin` does not publish it to Maven Central (only foundation libraries intended for external plugin authors should omit the skip and be eligible for Central). The skip is per-module and is checked since 0.9.0 of the central plugin. A module can be both: `backend-lib-queryengine-sql-parser` is a published library and the built-in plugin `queryengine.sql.parser`, so it sets `queryeer.plugin.id` but not `skipPublishing`.

The jlink, dev-mode, and stage-release scripts plus the GitHub Actions publish job all derive their module sets from the parent pom, so no separate list updates are needed there.

### Plugin Discovery

Queryeer always loads builtin plugins first and then per-user external plugins from the managed app-data `plugins/` directory. Builtins are platform components and are never user-disableable.

**Unfinished built-in plugins** (`UNFINISHED_BUILTIN_PLUGINS` in `src/plugins/discovery.ts`, today `core.flow`, the `.qflow` flow documents) aren't loaded, so none of their types, editors, views, commands or settings show. To work on one, run `localStorage.setItem("queryeer.unfinishedPlugins", "core.flow")` in the window's DevTools and reload; `localStorage.removeItem("queryeer.unfinishedPlugins")` turns it off again. Plugins that only contribute to one (the JDBC and Payloadbuilder flow nodes) don't depend on it.

Use `--safe-mode` to start with external plugin activation disabled. Safe mode still starts builtin plugins so the application can recover from a broken external plugin without losing core functionality.

**Installing a plugin ZIP** (`src/main/plugins/safe-zip.ts`) checks all of it before anything is written, then extracts it into `plugins/.staging/` and swaps it in. A ZIP is refused when:

- it is larger than 512 MiB, has more than 10,000 entries, or unpacks to more than 256 MiB in one file or 1 GiB in all. The entries are counted in the central directory before JSZip parses it, which would otherwise make an object for each of millions of records; sizes are counted while decompressing, since a ZIP can state them falsely;
- an entry's name, as stored and as JSZip reads it, isn't a relative path with `/` separators: `..` or `.` segments, an absolute path or drive letter, or a name Windows can't create or would read as another (reserved device names, `<>:"|?*\`, a trailing dot or space, a short name such as `PROGRA~1`). A plugin extracts the same on every platform;
- an entry is a symbolic link or another special file, two entries are the same path ignoring case and Unicode normalization, or a file has other entries inside it.

A ZIP plugin's frontend is extracted with the same checks into `plugins/.frontend-cache/`, in the user's own folder rather than the shared temp folder.

**Bundled plugins** (since 0.24) are verified plugins that ship with a release, in `resources/plugins/bundled/`: their ZIPs and `bundled-plugins.lock.json` (`{ "schemaVersion": 1, "plugins": [{ "id", "version", "file", "sha256", "url" }] }`). They are not built-ins. On the first start of a new app version, before the backend starts, Queryeer installs each one into the managed `plugins/` directory like a ZIP the user installed, so a newer version from the catalog can replace it later:

- a plugin that isn't installed is installed, and an older one is upgraded; enabled or disabled stays as it was;
- the same or a newer version is left as it is (never a downgrade);
- a plugin the user uninstalled stays uninstalled (`uninstalledIds` in `settings/plugins-lock.json`), until the user installs it by hand again;
- a ZIP that doesn't match its sha256, or holds another plugin or version than the lock says, isn't installed;
- each bundled version of a plugin is applied once (`bundledApplied`), so a plugin the user changes afterwards stays as they left it. A failure, or an install that has to wait because its files are in use, is tried again on the next start, and one plugin failing doesn't stop the others;
- nothing is installed in safe mode, and a developer plugin folder still replaces an installed plugin.

**After an upgrade** Queryeer reports what the new version broke, in one notification on its first start: installed plugins that loaded on the version before and don't now, bundled plugins that don't load, and bundled plugins it couldn't install. Each start records the app version and the installed plugins that loaded in `settings/plugin-load-history.json`, once the backend has reported its plugins. Disabled plugins, plugins changed since the start, developer folders and safe mode are left out, and so is a development run unless `QUERYEER_BUNDLED_PLUGINS_DIR` is set (it shares the app data with the installed app but reports the last release's version). A version before 0.24 recorded nothing, so the first 0.24 start reports every installed plugin that doesn't load. The report closes that start's own toasts about the same plugins; they stay in the notification center. From 0.26 the report goes into What's New instead when that dialog shows after the upgrade and is still open.

**What's New** (since 0.26, `src/plugins/core.about/`) shows after an upgrade, once per version: the "### Highlights" of each release notes file (`queryeer-desktop/release-notes/<version>.md`) between the version before and this one, taken from the bundled `CHANGELOG.md`, the bundled plugins the upgrade installed or updated, and, once the backend has loaded its plugins, the plugins the upgrade broke. Not on a fresh install, a downgrade, or with Settings → Notifications → Updates → Show What's New After Upgrades off; Help → What's New shows the newest highlights any time. A development run has no `CHANGELOG.md`; it reads the release notes files, else `dist/generated/CHANGELOG.md` (from `npm run dist:dir`).

It runs as a per-version task (`runCoreSettingsOncePerVersion` in `core.settings/service.ts`, core-only): in the one-time tasks' queue after settings load, once for each newer app version and on a fresh install. Its record in the settings module `core.settings.runperversion` is `{ "ranFor": "<version>" }`, written only when the task succeeds; while a run hasn't succeeded, `attempt` keeps the version before it, so a retry on a later start still knows it. It gets the version it last ran for as `previousVersion`; a task that never ran takes the version the last recorded start ran (`settings/plugin-load-history.json`, read before this start records), so the first version with a new task still sees the upgrade. An older version than `ranFor` (a downgrade, or a development run sharing the installed app's data) neither runs it nor records. The upgrade report waits for What's New to decide, at most 30 seconds. To try What's New in a development run, set `"core.about.whatsNew"` in the `core.settings.runperversion` settings module to `{ "ranFor": "0.24.0" }` and start again.

To try a bundle in a development run, set `QUERYEER_BUNDLED_PLUGINS_DIR` to a folder with the lock and the ZIPs, e.g. ones built with `npm run <plugin>:package` in the plugins repository.

**The plugin catalog in the app** (since 0.26, `src/main/plugins/marketplace-service.ts`, #239) reads the same signed catalog the release bundles from (`catalogUrl` in `packages/app/bundled-plugins.json`; `QUERYEER_PLUGIN_CATALOG_URL` reads another, a URL or a file, e.g. a local test catalog, which must still be signed with a trusted key) and offers each plugin's newest compatible version:

- compatibility is the release's (`src/main/plugins/catalog-compatibility.ts`, shared with `bundle-plugins.mjs`): no prereleases, `frontend.apiVersion` and `backend.apiVersion` against the app version, required dependencies against the installed version of that plugin (core's plugins carry the app version; a plugin in the catalog that isn't installed can't be had), so an update that needs another update first is offered after it; `backend.minJavaVersion` against the backend's Java, when its `release` file is found;
- the catalog is used only when its signature verifies, and entries it can't read are left out. The last verified one is cached in `<userData>/plugin-catalog/`, verified again when read, and not replaced by one with an older `generatedAt`. That protection lasts only as long as the cache (not on a first start, after the URL changes, or once its key is no longer trusted), and nothing limits a catalog's age, so a mirror that keeps serving an old signed catalog still hides updates. A failed check keeps the cached catalog, reports why, and is tried again on the next check, at most once a minute. A check within the hour of a successful one is answered from the cache unless forced;
- installing or updating downloads the ZIP (as the release does: https, or a file when the catalog names one; capped at the catalog's `size`), checks its sha256 and that its `plugin.json` is the plugin and version asked for, and installs it like a ZIP installed by hand, recording the download URL as its source. It is refused when something else installed the same or a newer version during the download. It applies on restart;
- a plugin whose files are gone counts as not installed, so it can be installed again;
- **a ZIP installed by hand** (Install ZIP, `plugins:install-from-zip`) is compared with the catalog first (`verifyZip`, `installZipByHand`), by its plugin.json id and version and its sha256: the catalog has them, installed; the catalog has the id and version with another sha256, or the plugin under an id spelled differently (case, spaces, as install folders compare ids), refused (the file was changed); not in the catalog, or the catalog can't be read, installed only after the user confirms an "Unverified source" dialog (Cancel is the default) showing the id, version and sha256. The main process decides: the window installs a confirmed ZIP again with `confirmedSha256`, and a file that no longer has that sha256, or changed after the check, is refused. A ZIP without a readable plugin.json goes straight to the install, which says what is wrong;
- **installed plugins** are compared the same way each time the state is read (`catalog.installed`), by the sha256 of the ZIP each was installed from (`integrity.archiveHash` in the lock; a plugin without one is left out). The Plugin Manager marks an unverified or changed one in the list and says why in its details, so a plugin becomes verified once the catalog lists the file it was installed from. It compares the ZIP as installed, not the files on disk now.

In the window, `core.marketplace` (`src/plugins/core.marketplace/`) holds what the main process reports (`marketplace-store.ts`) and adds the Plugin Manager's Updates and Available tabs; the Installed tab marks an installed plugin with a newer version and offers Update. It checks `FIRST_CHECK_DELAY_MS` (30 s) after the start, after startup's own notifications, and daily, unless `core.marketplace.updateCheck.enabled` is off, and tells about each plugin version once per session (the toast's Show Updates opens the Plugin Manager on Updates, once). A failed check doesn't stop the daily ones. The command `core.marketplace.checkForUpdates` checks at once and always answers. Opening the Updates or Available tab reads the catalog too (from the cache within the hour), whatever the setting.

### Release Flow

Release builds are local-first: the same `queryeer-desktop` scripts used by GitHub Actions can be run on a workstation before creating a real release.

From `queryeer-desktop/`, create a local test release directory build, with the version about to be released (the bundled plugins and the app check their version ranges against it):

```bash
QUERYEER_RELEASE_VERSION=0.24.0 npm run dist:release -- --dir
```

Build the platform installer/package for the current OS:

```bash
QUERYEER_RELEASE_VERSION=0.24.0 npm run dist:release
```

Without `QUERYEER_RELEASE_VERSION` it is a local package: it reports the last release's version, checks no version ranges, and leaves out a bundled plugin it can't bundle (e.g. one not released yet) with a warning, where a release fails. `QUERYEER_SKIP_BUNDLED_PLUGINS=true` packages it without bundled plugins, e.g. offline. `QUERYEER_UNSIGNED_PLUGIN_CATALOG=true` bundles from a catalog without a valid signature, e.g. a local test catalog. A release refuses both.

The release build performs these steps:

- Generates `dist/generated/CHANGELOG.md` from git history. `queryeer-desktop/CHANGELOG.md` is not committed. A release's hand-written notes, `queryeer-desktop/release-notes/<version>.md` (e.g. `0.25.0.md`), go above its commits: what a user should know that commit subjects don't say, such as plugins that moved out of core. Commit the file before tagging the release.
- Builds the Java backend modules and creates a jlink runtime image.
- Builds backend-owned plugin distributions with Maven Assembly under each plugin module's `target/<pluginId>/` directory.
- Stages production backend resources under `queryeer-desktop/dist/release-resources/` from those assembled plugin distributions.
- Stages the bundled plugins under `dist/release-resources/plugins/bundled/` (`scripts/bundle-plugins.mjs`). The plugins are listed in `packages/app/bundled-plugins.json`; for each one it takes the newest version in the [plugin catalog](https://github.com/kuseman/queryeer-desktop-plugins/blob/master/specs/plugin-catalog.md) that is not a prerelease and is compatible by its manifest: `frontend.apiVersion`, `backend.apiVersion` and the ranges of required dependencies against the release version (or a bundled dependency's chosen version), `backend.minJavaVersion` against the jlink runtime. `requiredCapabilities` aren't checked. It downloads each ZIP, checks it against the catalog's sha256 and writes `bundled-plugins.lock.json`. A plugin that isn't in the catalog or has no compatible version fails the release, so release a plugin the release bundles before the release itself. `QUERYEER_PLUGIN_CATALOG_URL` reads another catalog (a URL or a file).
  - **The catalog must be signed** ([catalog signing](https://github.com/kuseman/queryeer-desktop-plugins/blob/master/specs/catalog-signing.md)), for local packages too: `list.json.sig` next to it must verify the exact bytes of `list.json` with a key in `src/main/plugins/catalog-signature.ts`. A missing, invalid or unknown signature fails the build; a signature that doesn't verify is read again twice, 30 seconds apart, in case a cache served the catalog and its signature from different publishes. The lock records the key (`"catalog": { "keyId" }`), and a release copies a bundle (`QUERYEER_BUNDLED_PLUGINS_FROM`) only when its lock has one.
    - Rotating a key: add the new public key to `catalog-signature.ts` before the catalog is signed with it. A release bundles with the keys in the commit it is built from; the app's own catalog reader (since 0.26) trusts the keys of the version installed.
  - **Downloads:** remote sources are https only, also after redirects. The catalog is capped at 16 MiB, its signature at 4 KiB, and each ZIP at the catalog's `size` (512 MiB when the entry has none).
  - **Review:** with `QUERYEER_PREVIOUS_BUNDLED_PLUGINS_LOCK` (a URL or a file), each plugin is marked new, unchanged, updated or **downgraded** since that lock, in the log and the job summary. A different ZIP under a version that lock bundled fails a release, since plugin ZIPs are immutable; a downgrade, or a previous lock that can't be read, is a warning (an annotation in GitHub Actions). `release.yml` and `create-release.yml` pass the lock of the release tag before this one in history, which each release publishes next to its installers.
- Runs Electron Builder, bundling the generated changelog into the app root so the About dialog can read `CHANGELOG.md`.

The repository `plugins/builtin` directory is development scaffolding only. Release packaging must not rewrite those manifests.

GitHub release automation is split into two workflows:

- `create-release.yml`: manually dispatched with `major`, `minor`, or `patch`. It computes the next `vX.Y.Z`, checks that the bundled plugins can be bundled for it (so a missing or incompatible plugin stops the release before anything is tagged), bumps desktop and backend to that release version, commits and tags the release, then moves the backend Maven reactor to the next `-SNAPSHOT` version.
- `release.yml`: triggered by `v*` tags. It verifies the backend, uploads the whitelisted public backend artifacts for asynchronous Maven Central publication, stages `@queryeer/api` on npmjs (see [npm Publishing](#npm-publishing)), picks the bundled plugins once in its own job (`bundled-plugins`, which the platform builds copy through `QUERYEER_BUNDLED_PLUGINS_FROM`, so every platform ships the same versions; the job summary lists them; Maven Central and npmjs publish only after it succeeds), builds unsigned Windows, macOS, and Linux distributions in a matrix, generates the release changelog, and publishes a real GitHub release with the platform artifacts and `bundled-plugins.lock.json`. GitHub release creation does not wait for Maven Central. Manual `workflow_dispatch` runs exercise the read-only release-history and Central-coordinate checks but skip Maven Central, npmjs, and GitHub release publishing. Their `release_version` rehearses a version the packages aren't bumped to yet, e.g. the next release with its bundled plugins: the installers report that version and the package version checks are skipped. Without it, a dry run builds the packages' version.
- `recover-maven-release.yml`: manually verifies an existing Central deployment and release coordinates. It waits for in-progress deployments, resumes validated deployments, and only re-uploads after Central reports the original deployment as failed and no release coordinates exist.
- `recover-release.yml`: manually creates a missing GitHub release from distribution artifacts produced by an earlier release workflow run after verifying that the run commit matches the release tag.

#### npm Publishing

`@queryeer/api`, `@queryeer/jdbc-api` and `@queryeer/payloadbuilder-api` are published with npm trusted publishing (GitHub OIDC); no npm token is stored in the repository. Each package has its own trusted publisher on npmjs.com: `kuseman/queryeer-desktop`, workflow `release.yml`, configured as **stage-only**: the `publish-npm` job runs `npm stage publish` for each, which puts the version in the npm stage queue instead of making it live.

The two engine API packages (since 0.24) are versioned with `@queryeer/api` and need it at the same version (`peerDependencies`, set by `create-release.yml`). For now they re-export the JDBC and payloadbuilder types from `@queryeer/api`, so plugins can import from them already; the definitions move into them later.

A new npm package can only get a trusted publisher once it exists, so its first version is published by hand (a placeholder `0.0.0`, as for the engine API packages), and npm asks for a first publish from the workflow within a few days to validate the trusted publisher. If that window passes, remove the trusted publisher and add it again shortly before the release.

After every release run, a maintainer must approve each staged version (2FA required), `@queryeer/api` first, either:

- on the package's page on npmjs.com (staged versions), e.g. https://www.npmjs.com/package/@queryeer/api, or
- with `npm stage approve <stage-id>`. The stage id is in the `publish-npm` job summary.

Approval waits for npm's malware scan. The GitHub Release and Maven Central do not wait for approval, so approve right after the run; until then plugins cannot install the new `@queryeer/api` version.

The npm CLI version in `publish-npm` is pinned exactly (that job can mint a publish token). Staged publishing needs npm >= 11.15.0; bump the pin deliberately.

**Manual recovery publish.** If the `publish-npm` job fails, publish from the release tag on a workstation:

```bash
git checkout vX.Y.Z
cd queryeer-desktop
npm ci
npm run -w @queryeer/api build
npm run -w @queryeer/jdbc-api build
npm run -w @queryeer/payloadbuilder-api build
npm login                 # opens the browser to sign in
npm publish -w @queryeer/api --access public   # then the same for each engine API package the job didn't stage
```

Use `npm stage publish` instead of `npm publish` to keep the approval step. 2FA works as follows:

- Passkey/security key: npm prints `Authenticate your account at: https://www.npmjs.com/auth/cli/...`, offers to open the browser on ENTER, and waits until you confirm there.
- Authenticator app: npm prompts `Enter OTP:` in the terminal, or pass `--otp=123456`.

`npm login` sessions are short-lived (about 2 hours), so log in right before publishing. The stage-only setting restricts only the workflow's OIDC publishing, not maintainers publishing with their own account.

Artifacts do not use a trusted publisher certificate for now. macOS builds are ad-hoc signed for application integrity, but downloads may be blocked by Gatekeeper until users explicitly open the app or remove quarantine; public-friendly macOS releases will require Developer ID signing and notarization later.

## Documentation

- [Architecture Decision Records](documentation/)
- [Backend Protocol](documentation/BACKEND_PROTOCOL.md)
