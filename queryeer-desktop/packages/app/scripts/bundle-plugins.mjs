/**
 * Stages the plugins a release bundles (bundled-plugins.json) into dist/release-resources/plugins/bundled/: their ZIPs
 * and bundled-plugins.lock.json, which the app installs from on the first start of a new version.
 *
 *   node scripts/bundle-plugins.mjs [--out <dir>] [--java-home <dir>]   picks each plugin's newest compatible version in
 *                                                                         the plugin catalog and downloads it
 *   node scripts/bundle-plugins.mjs --from <dir> [--out <dir>]           copies a bundle staged before, checking it again
 *
 * The release picks the versions once and every platform build copies that bundle (QUERYEER_BUNDLED_PLUGINS_FROM), so
 * all platforms ship the same versions even when a plugin is released during the run.
 *
 * Compatibility is read from each version's manifest in the catalog, with the app's rules: frontend.apiVersion and the
 * version ranges of required dependencies (a bundled plugin's version, otherwise the release version, as core's plugins
 * carry it), checked only when QUERYEER_RELEASE_VERSION is set; backend.minJavaVersion against the Java the release
 * ships. requiredCapabilities are not checked.
 *
 * The catalog is trusted only when its signature (list.json.sig) verifies with a key in catalog-signature.ts.
 * QUERYEER_UNSIGNED_PLUGIN_CATALOG=true reads an unsigned one, e.g. a local test catalog; a release refuses it.
 * QUERYEER_PREVIOUS_BUNDLED_PLUGINS_LOCK (a URL or a file) is the previous release's lock: the job summary marks what
 * changed since, for the release's review.
 */
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCatalogSignature } from "../src/main/plugins/catalog-signature.ts";
import { compareVersions, parseVersion, satisfies } from "../src/main/plugins/semver.ts";

export const BUNDLED_PLUGINS_LOCK_FILE = "bundled-plugins.lock.json";

/** The most a download may be: the catalog, its signature, and a ZIP whose catalog entry has no size. */
export const CATALOG_MAX_BYTES = 16 * 1024 * 1024;
export const SIGNATURE_MAX_BYTES = 4 * 1024;
export const ZIP_MAX_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

/** The feature version (25) of the Java in `javaHome`, from its `release` file. */
export function javaFeatureVersion(javaHome) {
  const releaseFile = join(javaHome, "release");
  if (!existsSync(releaseFile)) {
    throw new Error(`No Java runtime in ${javaHome}: ${releaseFile} is missing`);
  }
  const match = /^JAVA_VERSION="(\d+)/m.exec(readFileSync(releaseFile, "utf8"));
  if (!match) {
    throw new Error(`${releaseFile} has no JAVA_VERSION`);
  }
  return Number(match[1]);
}

/**
 * Why a catalog version can't be bundled, or undefined when it can.
 *
 * @param target `{ appVersion?, javaFeatureVersion }`; without `appVersion` the ranges on Queryeer's version aren't checked
 * @param bundledVersionOf a dependency's version when it is a bundled plugin: its chosen version, or null when none can
 *   be chosen; undefined when it isn't bundled, so it is one of core's plugins, which carry the release version
 */
export function versionProblem(entry, target, bundledVersionOf = () => undefined) {
  if (entry.prerelease) {
    return "a prerelease";
  }
  const manifest = entry.manifest ?? {};
  const inRange = (version, range) => {
    try {
      return satisfies(version, range);
    } catch (error) {
      throw new Error(`can't check the range '${range}': ${message(error)}`);
    }
  };
  try {
    const apiVersion = manifest.frontend?.apiVersion;
    if (target.appVersion && typeof apiVersion === "string" && apiVersion.trim() !== "" && !inRange(target.appVersion, apiVersion)) {
      return `needs Queryeer ${apiVersion}, but this release is ${target.appVersion}`;
    }
    const minJavaVersion = manifest.backend?.minJavaVersion;
    if (typeof minJavaVersion === "string" && minJavaVersion.trim() !== "") {
      if (!/^\d+$/.test(minJavaVersion.trim())) {
        return `backend.minJavaVersion must be a Java version such as "25", not "${minJavaVersion}"`;
      }
      if (Number(minJavaVersion) > target.javaFeatureVersion) {
        return `needs Java ${minJavaVersion.trim()}, but the release ships Java ${target.javaFeatureVersion}`;
      }
    }
    for (const dependency of Array.isArray(manifest.dependencies) ? manifest.dependencies : []) {
      // An optional dependency out of range is left out at runtime; the plugin still loads
      if (typeof dependency !== "object" || dependency === null || dependency.optional === true || typeof dependency.version !== "string") {
        continue;
      }
      const bundledVersion = bundledVersionOf(dependency.id);
      if (bundledVersion === null) {
        return `needs ${dependency.id}, which can't be bundled`;
      }
      const version = bundledVersion ?? target.appVersion;
      if (version && !inRange(version, dependency.version)) {
        return `needs ${dependency.id} ${dependency.version}, but the release has ${version}`;
      }
    }
  } catch (error) {
    return message(error);
  }
  return undefined;
}

/**
 * Each bundled plugin's newest version that can be bundled, as `{ id, version, url, sha256, size?, passedOver }`
 * (`passedOver`: newer stable versions that can't, with the reason). Throws with every plugin that has none, unless
 * `leaveOut` is given: then those plugins are left out and `leaveOut` gets each reason (a local package).
 */
export function selectBundledVersions(catalog, ids, target, leaveOut) {
  if (catalog?.schemaVersion !== 1 || !Array.isArray(catalog.plugins)) {
    throw new Error(`The plugin catalog's schemaVersion is ${JSON.stringify(catalog?.schemaVersion)}; this release reads 1`);
  }
  const byId = new Map(catalog.plugins.map((plugin) => [plugin.id, plugin]));
  const bundled = new Set(ids);
  const chosen = new Map();
  const resolving = new Set();
  const problems = [];
  // Whether the plugin being chosen ran into a dependency still being chosen: when it then has no version, that is
  // provisional (an older version of the plugin below may not need it), so it is neither kept nor reported
  let cycleHit = false;

  const bundledVersionOf = (requiringId) => (dependencyId) => {
    if (!bundled.has(dependencyId)) {
      return undefined;
    }
    if (resolving.has(dependencyId)) {
      cycleHit = true;
      // versionProblem reports what this throws as the version's problem
      throw new Error(`needs ${dependencyId}, and ${dependencyId} needs ${requiringId}`);
    }
    return choose(dependencyId)?.version ?? null;
  };

  const choose = (id) => {
    if (chosen.has(id)) {
      return chosen.get(id);
    }
    resolving.add(id);
    const outerCycleHit = cycleHit;
    cycleHit = false;
    let choice = null;
    const plugin = byId.get(id);
    if (!plugin) {
      problems.push(`${id}: not in the plugin catalog`);
    } else {
      const rejected = [];
      const versions = [...(Array.isArray(plugin.versions) ? plugin.versions : [])].sort((left, right) => {
        try {
          return compareVersions(parseVersion(right.version), parseVersion(left.version));
        } catch {
          return 0;
        }
      });
      for (const entry of versions) {
        const problem = versionProblem(entry, target, bundledVersionOf(id));
        if (problem === undefined) {
          choice = { id, version: entry.version, url: entry.url, sha256: entry.sha256, size: entry.size, passedOver: rejected.filter((item) => !item.prerelease) };
          break;
        }
        rejected.push({ version: entry.version, prerelease: entry.prerelease === true, reason: problem });
      }
      if (!choice && !(cycleHit && resolving.size > 1)) {
        const tried = rejected.map((item) => `${item.version} is ${item.prerelease ? item.reason : `not compatible: ${item.reason}`}`);
        problems.push(`${id}: no version can be bundled${tried.length > 0 ? ` (${tried.join("; ")})` : ""}`);
      }
    }
    resolving.delete(id);
    // A plugin chosen from the top is always final; one that failed only on a dependency still being chosen is chosen
    // again from the top
    if (choice || !cycleHit || resolving.size === 0) {
      chosen.set(id, choice);
    }
    cycleHit = outerCycleHit || cycleHit;
    return choice;
  };

  const selected = ids.map(choose);
  if (problems.length > 0) {
    if (!leaveOut) {
      throw new Error(`Can't bundle the plugins:\n  ${[...new Set(problems)].join("\n  ")}`);
    }
    [...new Set(problems)].forEach((problem) => leaveOut(problem));
  }
  return selected.filter((choice) => choice !== null);
}

/** An error that trying again won't fix. */
function finalError(text) {
  return Object.assign(new Error(text), { final: true });
}

/**
 * The bytes at an https URL, a file: URL or a path, at most `maxBytes`; retries a failed download twice. http is
 * refused: a download that could be changed in transit is never read.
 */
export async function readSource(source, { maxBytes = Number.POSITIVE_INFINITY, timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  const tooLarge = `it is larger than ${maxBytes} bytes`;
  if (/^http:\/\//i.test(source)) {
    throw new Error(`Can't download ${source}: only https URLs are read`);
  }
  if (!/^https:\/\//i.test(source)) {
    const path = /^file:/i.test(source) ? fileURLToPath(source) : source;
    if (statSync(path).size > maxBytes) {
      throw new Error(`Can't read ${source}: ${tooLarge}`);
    }
    return readFileSync(path);
  }
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(source, { signal: AbortSignal.timeout(timeoutMs) });
      if (response.url && !response.url.startsWith("https:")) {
        await response.body?.cancel();
        throw finalError(`it redirects to ${response.url}, which isn't https`);
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`${response.status} ${response.statusText}`);
      }
      if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
        await response.body?.cancel();
        throw finalError(tooLarge);
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body ?? []) {
        length += chunk.length;
        if (length > maxBytes) {
          throw finalError(tooLarge);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      lastError = error;
      if (error?.final) {
        break;
      }
      if (attempt < 3) {
        await new Promise((done) => setTimeout(done, attempt * 2000));
      }
    }
  }
  throw new Error(`Can't download ${source}: ${message(lastError)}`);
}

/** Where the catalog's signature is: list.json.sig next to it. */
export function signatureSource(catalogSource) {
  if (/^(https|file):/i.test(catalogSource)) {
    const url = new URL(catalogSource);
    url.pathname += ".sig";
    return url.href;
  }
  return `${catalogSource}.sig`;
}

/**
 * The parsed catalog, after its signature verifies, and the id of the key that signed it. With `unsigned` the signature
 * isn't read and `keyId` is null: for a local test catalog only.
 *
 * The catalog and its signature are separate files, so right after a publish a cache may serve the new catalog with
 * the old signature: a signature that doesn't verify is read again, with the catalog, before it fails.
 */
export async function readSignedCatalog(source, { read = readSource, unsigned = false, trustedKeys, attempts = 3, retryDelayMs = 30_000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const bytes = await read(source, { maxBytes: CATALOG_MAX_BYTES, timeoutMs: 60_000 });
    if (unsigned) {
      return { catalog: JSON.parse(bytes.toString("utf8")), keyId: null };
    }
    let signature;
    try {
      signature = await read(signatureSource(source), { maxBytes: SIGNATURE_MAX_BYTES, timeoutMs: 60_000 });
    } catch (error) {
      throw new Error(`The plugin catalog isn't signed: ${message(error)}`);
    }
    try {
      const keyId = verifyCatalogSignature(bytes, signature.toString("utf8"), trustedKeys);
      return { catalog: JSON.parse(bytes.toString("utf8")), keyId };
    } catch (error) {
      if (attempt >= attempts) {
        throw error;
      }
      console.warn(`The plugin catalog's signature doesn't verify (${message(error)}); reading both again in ${retryDelayMs / 1000} seconds`);
      await new Promise((done) => setTimeout(done, retryDelayMs));
    }
  }
}

/**
 * How each bundled plugin changed since the previous release's lock, for the release's review. Each row's `kind` is
 * "new", "unchanged", "updated", "downgraded", "changed" (a different ZIP under the same version, which a release never
 * publishes) or "unknown" (`previous` null); `change` says it for people.
 */
export function bundledPluginChanges(previous, plugins) {
  const before = new Map((previous ?? []).map((plugin) => [plugin.id, plugin]));
  const order = (left, right) => {
    try {
      return compareVersions(parseVersion(left), parseVersion(right));
    } catch {
      return 0;
    }
  };
  const rows = plugins.map((plugin) => {
    const earlier = before.get(plugin.id);
    let kind = "unknown";
    let change = "unknown";
    if (previous) {
      if (!earlier) {
        [kind, change] = ["new", "new"];
      } else if (earlier.version !== plugin.version && order(plugin.version, earlier.version) < 0) {
        [kind, change] = ["downgraded", `**DOWNGRADED from ${earlier.version}**`];
      } else if (earlier.version !== plugin.version) {
        [kind, change] = ["updated", `updated from ${earlier.version}`];
      } else if (earlier.sha256 !== plugin.sha256) {
        [kind, change] = ["changed", "**CHANGED: a different ZIP under the same version**"];
      } else {
        [kind, change] = ["unchanged", "unchanged"];
      }
    }
    return { id: plugin.id, version: plugin.version, kind, change };
  });
  const removed = (previous ?? []).filter((earlier) => !plugins.some((plugin) => plugin.id === earlier.id)).map((earlier) => earlier.id);
  return { rows, removed };
}

/**
 * What the release's review can't let through, as errors, and what it must point out, as warnings. A different ZIP
 * under a released version fails a release: plugin ZIPs are immutable, so it means a release was replaced.
 */
export function reviewBundledPluginChanges({ rows }, previous, isRelease) {
  const errors = [];
  const warnings = [];
  for (const row of rows) {
    if (row.kind === "changed") {
      (isRelease ? errors : warnings).push(`${row.id} ${row.version} is a different ZIP than the previous release bundled under the same version`);
    } else if (row.kind === "downgraded") {
      warnings.push(`${row.id} is downgraded to ${row.version} since the previous release`);
    }
  }
  if (!previous.plugins) {
    warnings.push(`The changes since the previous release are unknown: ${previous.reason}`);
  }
  return { errors, warnings };
}

/** The previous release's lock's plugins, or null with the reason. */
export async function readPreviousLock(source, read = readSource) {
  try {
    const lock = JSON.parse((await read(source, { maxBytes: CATALOG_MAX_BYTES })).toString("utf8"));
    if (lock?.schemaVersion !== 1 || !Array.isArray(lock.plugins)) {
      return { plugins: null, reason: `${source} must have schemaVersion 1 and a plugins array` };
    }
    return { plugins: lock.plugins, reason: undefined };
  } catch (error) {
    return { plugins: null, reason: message(error) };
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function zipFileName(id, version) {
  return `${id}-${version}.zip`;
}

/** `catalog`: `{ keyId }` of the signed catalog the plugins were picked from; left out when it wasn't signed. */
function writeLock(outDir, plugins, catalog) {
  const lock = { schemaVersion: 1, ...(catalog?.keyId ? { catalog: { keyId: catalog.keyId } } : {}), plugins };
  writeFileSync(join(outDir, BUNDLED_PLUGINS_LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
}

function emptyDirectory(directory) {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
}

/**
 * Picks the versions, downloads and checks each ZIP, and writes them with the lock to `outDir`. Returns the lock's
 * plugins. `signedBy`: the key id that signed the catalog, recorded in the lock; null for an unsigned catalog.
 */
export async function bundleFromCatalog({ catalog, ids, target, outDir, leaveOut, signedBy = null, read = readSource, log = console.log }) {
  const selected = selectBundledVersions(catalog, ids, target, leaveOut);
  emptyDirectory(outDir);
  const plugins = [];
  for (const choice of selected) {
    for (const skipped of choice.passedOver) {
      log(`  ${choice.id} ${skipped.version} is left out: ${skipped.reason}`);
    }
    const bytes = await read(choice.url, { maxBytes: typeof choice.size === "number" ? choice.size : ZIP_MAX_BYTES });
    const actual = sha256(bytes);
    if (actual !== choice.sha256?.toLowerCase()) {
      throw new Error(`${choice.url} doesn't match the catalog's sha256 (${choice.sha256}, downloaded ${actual})`);
    }
    if (typeof choice.size === "number" && bytes.length !== choice.size) {
      throw new Error(`${choice.url} is ${bytes.length} bytes, the catalog says ${choice.size}`);
    }
    const file = zipFileName(choice.id, choice.version);
    writeFileSync(join(outDir, file), bytes);
    plugins.push({ id: choice.id, version: choice.version, file, sha256: actual, url: choice.url });
    log(`  ${choice.id} ${choice.version}`);
  }
  writeLock(outDir, plugins, signedBy ? { keyId: signedBy } : null);
  return plugins;
}

/**
 * Copies a bundle staged before to `outDir`, after checking that it holds exactly `ids` and each ZIP's sha256. With
 * `requireSigned` (a release) the bundle must have been picked from a signed catalog.
 */
export function copyBundle({ sourceDir, ids, outDir, requireSigned = false, log = console.log }) {
  const lockPath = join(sourceDir, BUNDLED_PLUGINS_LOCK_FILE);
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  if (lock?.schemaVersion !== 1 || !Array.isArray(lock.plugins)) {
    throw new Error(`${lockPath} must have schemaVersion 1 and a plugins array`);
  }
  if (requireSigned && typeof lock.catalog?.keyId !== "string") {
    throw new Error(`${lockPath} wasn't picked from a signed plugin catalog; a release bundles only from one`);
  }
  const lockIds = lock.plugins.map((plugin) => plugin.id).sort();
  const expected = [...ids].sort();
  if (JSON.stringify(lockIds) !== JSON.stringify(expected)) {
    throw new Error(`${lockPath} bundles ${lockIds.join(", ")}, but bundled-plugins.json lists ${expected.join(", ")}`);
  }
  if (resolve(sourceDir) === resolve(outDir)) {
    throw new Error(`The bundle to copy is already in ${outDir}`);
  }
  emptyDirectory(outDir);
  for (const plugin of lock.plugins) {
    if (plugin.file !== zipFileName(plugin.id, plugin.version)) {
      throw new Error(`${lockPath}: ${plugin.id} names the file ${plugin.file}`);
    }
    const bytes = readFileSync(join(sourceDir, plugin.file));
    if (sha256(bytes) !== plugin.sha256) {
      throw new Error(`${plugin.file} doesn't match its sha256 in ${lockPath}`);
    }
    copyFileSync(join(sourceDir, plugin.file), join(outDir, plugin.file));
    log(`  ${plugin.id} ${plugin.version}`);
  }
  writeLock(outDir, lock.plugins, lock.catalog);
  return lock.plugins;
}

function argument(args, name) {
  const index = args.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} needs a value`);
  }
  return value;
}

async function main(args, env) {
  const config = JSON.parse(readFileSync(join(projectRoot, "bundled-plugins.json"), "utf8"));
  const ids = config.plugins;
  const releaseVersion = env.QUERYEER_RELEASE_VERSION?.trim() || undefined;
  const outDir = resolve(argument(args, "--out") ?? join(env.QUERYEER_RELEASE_RESOURCES_DIR ?? join(projectRoot, "dist", "release-resources"), "plugins", "bundled"));

  const unsigned = env.QUERYEER_UNSIGNED_PLUGIN_CATALOG === "true";
  if (unsigned && releaseVersion) {
    throw new Error("QUERYEER_UNSIGNED_PLUGIN_CATALOG is for local packages; a release bundles only from a signed catalog");
  }
  if (env.QUERYEER_SKIP_BUNDLED_PLUGINS === "true") {
    if (releaseVersion) {
      throw new Error("QUERYEER_SKIP_BUNDLED_PLUGINS is for local packages; a release always bundles its plugins");
    }
    rmSync(outDir, { recursive: true, force: true });
    console.log("Skipped bundling plugins (QUERYEER_SKIP_BUNDLED_PLUGINS=true)");
    return;
  }

  const from = argument(args, "--from") ?? (env.QUERYEER_BUNDLED_PLUGINS_FROM?.trim() || undefined);
  let plugins;
  if (from) {
    console.log(`Copying the bundled plugins from ${from}:`);
    plugins = copyBundle({ sourceDir: resolve(from), ids, outDir, requireSigned: Boolean(releaseVersion) });
  } else {
    const javaHome = argument(args, "--java-home") ?? env.QUERYEER_JLINK_OUTPUT ?? env.JAVA_HOME;
    if (!javaHome) {
      throw new Error("Pass --java-home, or set QUERYEER_JLINK_OUTPUT or JAVA_HOME, to the Java the release ships");
    }
    const target = { appVersion: releaseVersion, javaFeatureVersion: javaFeatureVersion(resolve(javaHome)) };
    const catalogSource = env.QUERYEER_PLUGIN_CATALOG_URL?.trim() || config.catalogUrl;
    if (!releaseVersion) {
      console.log("Not a release (QUERYEER_RELEASE_VERSION isn't set): frontend.apiVersion and dependency ranges aren't checked, and a plugin that can't be bundled is left out");
    }
    console.log(`Bundling plugins from ${catalogSource} for Java ${target.javaFeatureVersion}${releaseVersion ? ` and Queryeer ${releaseVersion}` : ""}:`);
    let catalog;
    let keyId;
    try {
      ({ catalog, keyId } = await readSignedCatalog(catalogSource, { unsigned }));
    } catch (error) {
      throw new Error(`Can't read the plugin catalog ${catalogSource}: ${message(error)}`);
    }
    console.log(keyId ? `The catalog is signed by ${keyId}` : "The catalog's signature isn't checked (QUERYEER_UNSIGNED_PLUGIN_CATALOG=true)");
    // A local package leaves out what it can't bundle, e.g. a plugin that isn't released yet; a release fails on it
    const leaveOut = releaseVersion ? undefined : (problem) => console.warn(`  Left out: ${problem}`);
    plugins = await bundleFromCatalog({ catalog, ids, target, outDir, leaveOut, signedBy: keyId });

    const previousLockSource = env.QUERYEER_PREVIOUS_BUNDLED_PLUGINS_LOCK?.trim() || undefined;
    const previous = previousLockSource ? await readPreviousLock(previousLockSource) : { plugins: null, reason: "QUERYEER_PREVIOUS_BUNDLED_PLUGINS_LOCK isn't set" };
    const changes = bundledPluginChanges(previous.plugins, plugins);
    const { rows, removed } = changes;
    for (const row of rows) {
      console.log(`  ${row.id} ${row.version}: ${row.change}`);
    }
    for (const id of removed) {
      console.log(`  ${id}: no longer bundled`);
    }
    const review = reviewBundledPluginChanges(changes, previous, Boolean(releaseVersion));
    // In GitHub Actions they show as the run's annotations, not only in the summary
    for (const warning of review.warnings) {
      console.warn(env.GITHUB_ACTIONS ? `::warning::${warning}` : `warning: ${warning}`);
    }
    for (const error of review.errors) {
      console.error(env.GITHUB_ACTIONS ? `::error::${error}` : `error: ${error}`);
    }
    if (env.GITHUB_STEP_SUMMARY) {
      const lines = [
        "### Bundled plugins",
        "",
        keyId ? `From the plugin catalog signed by \`${keyId}\`.` : "**From an unsigned plugin catalog.**",
        previous.plugins ? `Changes since the previous release's lock (${previousLockSource}).` : `Changes unknown: no previous release's lock (${previous.reason}).`,
        "",
        "| Plugin | Version | Since the previous release |",
        "| --- | --- | --- |",
        ...rows.map((row) => `| ${row.id} | ${row.version} | ${row.change} |`),
        ...removed.map((id) => `| ${id} | | no longer bundled |`)
      ];
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
    }
    if (review.errors.length > 0) {
      throw new Error(`The bundled plugins can't be released:\n  ${review.errors.join("\n  ")}`);
    }
  }
  console.log(`Staged ${plugins.length} bundled plugins: ${outDir}`);
}

// Real paths on both sides: Node resolves links in the module's path but not in argv[1], so a checkout reached through
// a junction or symlink would otherwise skip main() and stage nothing
if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(message(error));
    // Not process.exit(): on Windows it aborts in libuv while fetch's sockets are closing
    process.exitCode = 1;
  });
}
