/**
 * Which versions in the plugin catalog (queryeer-desktop-plugins specs/plugin-catalog.md) a Queryeer can use. Shared by
 * the release, which bundles the newest compatible version of each bundled plugin (scripts/bundle-plugins.mjs), and the
 * app, which offers the newest compatible version as an update (marketplace-service.ts), so both agree.
 *
 * Node built-ins and semver.ts only, imported with its .ts extension: the release script runs this file directly.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, parseVersion, satisfies } from "./semver.ts";
import { MOVED_PLUGIN_IDS, isCorePluginId } from "../../core/plugin-runtime/moved-plugin-ids.ts";

/** One version of a plugin in the catalog; `manifest` is its plugin.json. */
export type CatalogVersion = {
  version: string;
  prerelease?: boolean;
  publishedAt?: string;
  url: string;
  sha256: string;
  size?: number;
  releaseNotesUrl?: string;
  manifest?: CatalogManifest;
};

export type CatalogManifest = {
  id?: string;
  name?: string;
  description?: string;
  categories?: unknown;
  dependencies?: unknown;
  frontend?: { apiVersion?: unknown };
  backend?: { minJavaVersion?: unknown; apiVersion?: unknown };
};

export type CatalogPlugin = {
  id: string;
  name?: string;
  description?: string;
  repository?: string;
  versions: CatalogVersion[];
};

export type PluginCatalog = {
  schemaVersion: 1;
  generatedAt?: string;
  plugins: CatalogPlugin[];
};

/**
 * What a version is checked against. Without `appVersion` the ranges on Queryeer's version aren't checked (a local
 * package); without `javaFeatureVersion` neither is `backend.minJavaVersion` (a Java the app can't tell).
 */
export type CatalogTarget = { appVersion?: string; javaFeatureVersion?: number };

/**
 * A required dependency's version: a string; `null`/`undefined` when it can't be had (not installed, or not bundled); or
 * why it can't be used though it is there (`{ unavailable: "is disabled" }`). Not asked for Queryeer's own plugins
 * (`core.` ids), which carry Queryeer's version. Since 0.28 the query engines are plugins too, so a dialect or catalog
 * needs its engine installed (or bundled).
 */
export type DependencyVersionOf = (dependencyId: string) => string | null | undefined | { unavailable: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether the parsed catalog is one this reads; throws with the reason when it isn't. */
export function checkCatalogFormat(catalog: unknown): PluginCatalog {
  const candidate = catalog as { schemaVersion?: unknown; plugins?: unknown } | null;
  if (candidate?.schemaVersion !== 1 || !Array.isArray(candidate.plugins)) {
    throw new Error(`The plugin catalog's schemaVersion is ${JSON.stringify(candidate?.schemaVersion)}; this Queryeer reads 1`);
  }
  return candidate as PluginCatalog;
}

/** The feature version (25) of the Java in `javaHome`, from its `release` file. Throws when there is none. */
export function javaFeatureVersion(javaHome: string): number {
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

/** Why a catalog version can't be used, or undefined when it can. Prereleases never can. */
export function versionProblem(entry: CatalogVersion, target: CatalogTarget, dependencyVersionOf: DependencyVersionOf = () => undefined): string | undefined {
  if (entry.prerelease) {
    return "a prerelease";
  }
  const manifest = entry.manifest ?? {};
  const inRange = (version: string, range: string) => {
    try {
      return satisfies(version, range);
    } catch (error) {
      throw new Error(`can't check the range '${range}': ${message(error)}`);
    }
  };
  try {
    // Each half's range on Queryeer's version (backend.apiVersion since 0.26): a release skips a half outside its range
    for (const apiVersion of [manifest.frontend?.apiVersion, manifest.backend?.apiVersion]) {
      if (target.appVersion && typeof apiVersion === "string" && apiVersion.trim() !== "" && !inRange(target.appVersion, apiVersion)) {
        return `needs Queryeer ${apiVersion}, not ${target.appVersion}`;
      }
    }
    const minJavaVersion = manifest.backend?.minJavaVersion;
    if (typeof minJavaVersion === "string" && minJavaVersion.trim() !== "") {
      if (!/^\d+$/.test(minJavaVersion.trim())) {
        return `backend.minJavaVersion must be a Java version such as "25", not "${minJavaVersion}"`;
      }
      if (target.javaFeatureVersion !== undefined && Number(minJavaVersion) > target.javaFeatureVersion) {
        return `needs Java ${minJavaVersion.trim()}, not ${target.javaFeatureVersion}`;
      }
    }
    for (const declared of Array.isArray(manifest.dependencies) ? manifest.dependencies : []) {
      // A plain id or { id, version?, optional? }
      const dependency = typeof declared === "string" ? { id: declared } : declared;
      // An optional dependency that is missing or out of range is left out at runtime; the plugin still loads
      if (typeof dependency !== "object" || dependency === null || typeof dependency.id !== "string" || dependency.optional === true) {
        continue;
      }
      // An engine's old built-in id means the plugin that took it over
      const id = MOVED_PLUGIN_IDS[dependency.id] ?? dependency.id;
      const range = typeof dependency.version === "string" ? dependency.version : undefined;
      let version: string | undefined;
      if (isCorePluginId(id)) {
        version = target.appVersion;
      } else {
        const dependencyVersion = dependencyVersionOf(id);
        if (dependencyVersion === null || dependencyVersion === undefined) {
          return `needs ${id}, which isn't available`;
        }
        if (typeof dependencyVersion === "object") {
          return `needs ${id}, which ${dependencyVersion.unavailable}`;
        }
        version = dependencyVersion;
      }
      if (range && version && !inRange(version, range)) {
        return `needs ${id} ${range}, not ${version}`;
      }
    }
  } catch (error) {
    return message(error);
  }
  return undefined;
}

/** The versions newest first; a version that doesn't parse goes last. */
export function newestFirst<T extends { version: string }>(versions: readonly T[]): T[] {
  const parsed = (text: string) => {
    try {
      return parseVersion(text);
    } catch {
      return null;
    }
  };
  return [...versions].sort((left, right) => {
    const [a, b] = [parsed(left.version), parsed(right.version)];
    if (!a || !b) {
      return a ? -1 : b ? 1 : 0;
    }
    return compareVersions(b, a);
  });
}

/**
 * The plugin's newest version that can be used, and the newer stable ones that can't (`passedOver`, with the reason),
 * newest first. `newest` is undefined when none can.
 */
export function newestCompatibleVersion(
  plugin: CatalogPlugin,
  target: CatalogTarget,
  dependencyVersionOf?: DependencyVersionOf
): { newest?: CatalogVersion; passedOver: { version: string; reason: string }[] } {
  const passedOver: { version: string; reason: string }[] = [];
  for (const entry of newestFirst(Array.isArray(plugin.versions) ? plugin.versions : [])) {
    const problem = versionProblem(entry, target, dependencyVersionOf);
    if (problem === undefined) {
      return { newest: entry, passedOver };
    }
    if (!entry.prerelease) {
      passedOver.push({ version: entry.version, reason: problem });
    }
  }
  return { passedOver };
}

/** Whether `candidate` is newer than `installed`; false when either doesn't parse. */
export function isNewerVersion(candidate: string, installed: string): boolean {
  try {
    return compareVersions(parseVersion(candidate), parseVersion(installed)) > 0;
  } catch {
    return false;
  }
}
