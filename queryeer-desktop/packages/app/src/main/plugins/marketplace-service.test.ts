import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ManagedPluginInventory } from "@queryeer/api/plugin/PluginInventory.js";
import { backendJavaFeatureVersion, MarketplaceService, type MarketplaceFetch } from "./marketplace-service";

const CATALOG_URL = "https://plugins.example.test/catalog/list.json";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const trustedKeys = [{ keyId: "catalog-test-1", publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") }];

function signatureOf(bytes: Buffer): string {
  return JSON.stringify({ keyId: "catalog-test-1", algorithm: "ed25519", signature: sign(null, bytes, privateKey).toString("base64") });
}

const zipBytes = Buffer.from("not really a zip, the fake inventory doesn't open it");
const zipSha256 = createHash("sha256").update(zipBytes).digest("hex");

function version(v: string, manifest: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    version: v,
    prerelease: false,
    url: `https://plugins.example.test/releases/${v}.zip`,
    sha256: zipSha256,
    size: zipBytes.length,
    releaseNotesUrl: `https://plugins.example.test/notes/${v}`,
    manifest: { name: "From the manifest", categories: ["queryengine", "unknown-category"], ...manifest },
    ...extra
  };
}

function catalogJson(generatedAt: string, plugins: unknown[]): Buffer {
  return Buffer.from(JSON.stringify({ schemaVersion: 1, generatedAt, plugins }));
}

const standardPlugins = [
  { id: "com.example.installed", name: "Installed", versions: [version("1.0.0"), version("1.2.0"), version("2.0.0", { frontend: { apiVersion: ">=0.27.0" } })] },
  { id: "com.example.new", description: "A new one", repository: "https://github.example.test/new", versions: [version("0.1.0"), version("0.2.0-rc.1", {}, { prerelease: true })] },
  { id: "com.example.needs-other", versions: [version("1.0.0", { dependencies: [{ id: "com.example.new", version: ">=0.1.0" }] })] },
  { id: "com.example.java", versions: [version("1.0.0", { backend: { minJavaVersion: "99" } })] },
  { id: "com.example.current", versions: [version("3.0.0")] }
];
for (const plugin of standardPlugins) {
  for (const entry of plugin.versions) {
    entry.url = `https://plugins.example.test/releases/${plugin.id}/${entry.version}.zip`;
  }
}

async function pluginZip(manifest: Record<string, unknown>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("plugin.json", JSON.stringify({ schemaVersion: 1, name: "A plugin", ...manifest }));
  return zip.generateAsync({ type: "nodebuffer" });
}

type Served = Map<string, Buffer | { status: number } | { redirect: string; body: Buffer } | { delayed: Buffer; before: () => void }>;

function fakeFetch(served: Served, requests: string[]): MarketplaceFetch {
  return async (url) => {
    requests.push(url);
    const entry = served.get(url);
    if (!entry) {
      return new Response("missing", { status: 404, statusText: "Not Found" });
    }
    if ("status" in entry) {
      return new Response("failed", { status: entry.status });
    }
    if ("delayed" in entry) {
      // Something happens while the download runs
      entry.before();
      const response = new Response(new Uint8Array(entry.delayed));
      Object.defineProperty(response, "url", { value: url });
      return response;
    }
    if ("redirect" in entry) {
      const response = new Response(new Uint8Array(entry.body));
      Object.defineProperty(response, "url", { value: entry.redirect });
      return response;
    }
    const response = new Response(new Uint8Array(entry));
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
}

function serveCatalog(served: Served, bytes: Buffer, signature = signatureOf(bytes)) {
  served.set(CATALOG_URL, bytes);
  served.set(`${CATALOG_URL}.sig`, Buffer.from(signature));
}

describe("MarketplaceService", () => {
  let cacheDir: string;
  let served: Served;
  let requests: string[];
  let installed: { id: string; version: string; uninstallPending?: boolean; status?: string }[];
  let installs: { path: string; sourceUrl?: string; existed: boolean }[];
  let now: Date;

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), "queryeer-marketplace-"));
    served = new Map();
    requests = [];
    installed = [
      { id: "com.example.installed", version: "1.0.0" },
      { id: "com.example.current", version: "3.0.0" }
    ];
    installs = [];
    now = new Date("2026-12-01T10:00:00Z");
    serveCatalog(served, catalogJson("2026-11-30T12:00:00Z", standardPlugins));
  });

  afterEach(() => {
    rmSync(cacheDir, { recursive: true, force: true });
  });

  /** Serves real ZIPs for these versions, with the catalog's sha256 and size; `manifest` overrides what the ZIP holds. */
  async function serveZips(zips: { id: string; version: string; manifest?: Record<string, unknown> }[]) {
    const plugins = structuredClone(standardPlugins);
    for (const zip of zips) {
      const entry = plugins.find((plugin) => plugin.id === zip.id)!.versions.find((candidate) => candidate.version === zip.version)!;
      const bytes = await pluginZip(zip.manifest ?? { id: zip.id, version: zip.version });
      entry.sha256 = createHash("sha256").update(bytes).digest("hex");
      entry.size = bytes.length;
      served.set(entry.url, bytes);
    }
    serveCatalog(served, catalogJson("2026-11-30T12:00:00Z", plugins));
  }

  function service(options: { catalogUrl?: string; java?: number } = {}) {
    return new MarketplaceService({
      catalogUrl: options.catalogUrl ?? CATALOG_URL,
      cacheDir,
      appVersion: "0.26.0",
      javaFeatureVersion: () => options.java ?? 25,
      inventory: {
        getInventory: async () =>
          ({ pluginsDir: "", lockfilePath: "", safeMode: false, plugins: installed.map((plugin) => ({ ...plugin, name: plugin.id })) }) as unknown as ManagedPluginInventory,
        installFromZip: async (path, { sourceUrl }) => {
          installs.push({ path, sourceUrl, existed: existsSync(path) });
          return { accepted: true, restartRequired: true };
        }
      },
      fetch: fakeFetch(served, requests),
      trustedKeys,
      now: () => now
    });
  }

  it("compares the verified catalog with the installed plugins", async () => {
    const state = await service().check();

    expect(state.error).toBeUndefined();
    expect(state.catalog).toMatchObject({ fetchedAt: "2026-12-01T10:00:00.000Z", generatedAt: "2026-11-30T12:00:00Z", keyId: "catalog-test-1" });
    const byId = new Map(state.catalog!.plugins.map((plugin) => [plugin.id, plugin]));
    expect(byId.get("com.example.installed")).toEqual({
      id: "com.example.installed",
      name: "Installed",
      categories: ["queryengine"],
      installedVersion: "1.0.0",
      available: { version: "1.2.0", size: zipBytes.length, releaseNotesUrl: "https://plugins.example.test/notes/1.2.0" },
      update: { version: "1.2.0", size: zipBytes.length, releaseNotesUrl: "https://plugins.example.test/notes/1.2.0" },
      unavailableReason: "2.0.0 needs Queryeer >=0.27.0, not 0.26.0"
    });
    // Not installed, so no update; the prerelease is never offered
    expect(byId.get("com.example.new")).toMatchObject({ name: "From the manifest", description: "A new one", available: { version: "0.1.0" } });
    expect(byId.get("com.example.new")!.update).toBeUndefined();
    expect(byId.get("com.example.new")!.unavailableReason).toBeUndefined();
    // A required plugin that isn't installed
    expect(byId.get("com.example.needs-other")).toMatchObject({ unavailableReason: "1.0.0 needs com.example.new, which isn't available" });
    expect(byId.get("com.example.needs-other")!.available).toBeUndefined();
    expect(byId.get("com.example.java")!.unavailableReason).toBe("1.0.0 needs Java 99, not 25");
    expect(byId.get("com.example.current")).toMatchObject({ installedVersion: "3.0.0", available: { version: "3.0.0" } });
    expect(byId.get("com.example.current")!.update).toBeUndefined();
  });

  it("checks a required plugin against its installed version, and doesn't count one waiting to be uninstalled", async () => {
    installed.push({ id: "com.example.new", version: "0.1.0" });
    expect((await service().check()).catalog!.plugins.find((plugin) => plugin.id === "com.example.needs-other")!.available).toEqual(
      expect.objectContaining({ version: "1.0.0" })
    );
    installed[installed.length - 1].uninstallPending = true;
    const state = await service().getState();
    expect(state.catalog!.plugins.find((plugin) => plugin.id === "com.example.new")!.installedVersion).toBeUndefined();
    expect(state.catalog!.plugins.find((plugin) => plugin.id === "com.example.needs-other")!.available).toBeUndefined();
  });

  it("doesn't check Java when the backend's version is unknown", async () => {
    const marketplace = new MarketplaceService({
      catalogUrl: CATALOG_URL,
      cacheDir,
      appVersion: "0.26.0",
      javaFeatureVersion: () => {
        throw new Error("no Java found");
      },
      inventory: { getInventory: async () => ({ pluginsDir: "", lockfilePath: "", safeMode: false, plugins: [] }), installFromZip: async () => ({ accepted: true, restartRequired: true }) },
      fetch: fakeFetch(served, requests),
      trustedKeys
    });
    expect((await marketplace.check()).catalog!.plugins.find((plugin) => plugin.id === "com.example.java")!.available).toEqual(expect.objectContaining({ version: "1.0.0" }));
  });

  it("rejects a catalog whose signature doesn't verify, is missing, or comes from an unknown key", async () => {
    serveCatalog(served, catalogJson("2026-11-30T12:00:00Z", standardPlugins), signatureOf(Buffer.from("other bytes")));
    let state = await service().check();
    expect(state.catalog).toBeUndefined();
    expect(state.error).toContain("doesn't match its content");
    expect(state.checkedAt).toBe("2026-12-01T10:00:00.000Z");

    served.delete(`${CATALOG_URL}.sig`);
    state = await service().check();
    expect(state.error).toContain("The plugin catalog isn't signed");

    served.set(`${CATALOG_URL}.sig`, Buffer.from(JSON.stringify({ keyId: "someone-else", algorithm: "ed25519", signature: "AAAA" })));
    expect((await service().check()).error).toContain("signed with someone-else, which this Queryeer doesn't trust");
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it("keeps the last verified catalog when a later check fails, and clears the error when one succeeds", async () => {
    const marketplace = service();
    await marketplace.check();
    served.set(CATALOG_URL, { status: 503 });

    let state = await marketplace.check({ force: true });
    expect(state.error).toContain("503");
    expect(state.catalog?.plugins).toHaveLength(5);

    serveCatalog(served, catalogJson("2026-11-30T13:00:00Z", standardPlugins));
    // A failed check is tried again on the next one, but not within the minute
    state = await marketplace.check();
    expect(state.error).toContain("503");
    now = new Date("2026-12-01T10:01:00Z");
    state = await marketplace.check();
    expect(state.error).toBeUndefined();
    expect(state.catalog?.generatedAt).toBe("2026-11-30T13:00:00Z");
  });

  it("never replaces the catalog with an older one, even after a restart", async () => {
    await service().check();
    serveCatalog(served, catalogJson("2026-11-29T12:00:00Z", [standardPlugins[0]]));

    const state = await service().check({ force: true });
    expect(state.error).toContain("older (published 2026-11-29T12:00:00Z) than the one read before (2026-11-30T12:00:00Z)");
    expect(state.catalog?.plugins).toHaveLength(5);

    serveCatalog(served, Buffer.from(JSON.stringify({ schemaVersion: 1, plugins: [] })));
    expect((await service().check({ force: true })).error).toContain("published at an unknown time");
  });

  it("answers from the cache within the hour unless forced", async () => {
    const marketplace = service();
    await marketplace.check();
    expect(requests).toHaveLength(2);

    now = new Date("2026-12-01T10:30:00Z");
    await marketplace.check();
    expect(requests).toHaveLength(2);
    await marketplace.check({ force: true });
    expect(requests).toHaveLength(4);

    now = new Date("2026-12-01T12:00:00Z");
    await marketplace.check();
    expect(requests).toHaveLength(6);
  });

  it("reads one catalog for checks that overlap", async () => {
    const marketplace = service();
    await Promise.all([marketplace.check(), marketplace.check({ force: true })]);
    expect(requests).toHaveLength(2);
  });

  it("uses the cached catalog after a restart, but not one from another URL or one that no longer verifies", async () => {
    await service().check();
    served.clear();

    const state = await service().getState();
    expect(state.catalog?.fetchedAt).toBe("2026-12-01T10:00:00.000Z");
    expect(state.catalog?.plugins).toHaveLength(5);
    expect(requests).toHaveLength(2);

    expect((await service({ catalogUrl: "https://other.example.test/list.json" }).getState()).catalog).toBeUndefined();

    writeFileSync(join(cacheDir, "list.json"), catalogJson("2026-11-30T12:00:00Z", []));
    expect((await service().getState()).catalog).toBeUndefined();
  });

  it("refuses http and a redirect away from https", async () => {
    expect((await service({ catalogUrl: "http://plugins.example.test/list.json" }).check()).error).toContain("only https URLs are read");

    served.set(CATALOG_URL, { redirect: "http://elsewhere.example.test/list.json", body: catalogJson("2026-11-30T12:00:00Z", []) });
    expect((await service().check()).error).toContain("redirects to http://elsewhere.example.test/list.json, which isn't https");
  });

  it("reads a local catalog from a path", async () => {
    const dir = join(cacheDir, "local");
    mkdirSync(dir);
    const bytes = catalogJson("2026-11-30T12:00:00Z", standardPlugins);
    writeFileSync(join(dir, "list.json"), bytes);
    writeFileSync(join(dir, "list.json.sig"), signatureOf(bytes));
    expect((await service({ catalogUrl: join(dir, "list.json") }).check()).catalog?.plugins).toHaveLength(5);
  });

  it("installs the newest usable version from a checked download, and removes the download", async () => {
    await serveZips([{ id: "com.example.installed", version: "1.2.0" }, { id: "com.example.new", version: "0.1.0" }]);
    const marketplace = service();
    const result = await marketplace.install("com.example.installed");

    expect(result).toEqual({ accepted: true, restartRequired: true });
    expect(installs).toHaveLength(1);
    expect(installs[0]).toMatchObject({ sourceUrl: "https://plugins.example.test/releases/com.example.installed/1.2.0.zip", existed: true });
    expect(existsSync(installs[0].path)).toBe(false);

    expect(await marketplace.install("com.example.new")).toMatchObject({ accepted: true });
    expect(installs[1].sourceUrl).toBe("https://plugins.example.test/releases/com.example.new/0.1.0.zip");
  });

  it("reinstalls a plugin whose files are gone", async () => {
    await serveZips([{ id: "com.example.current", version: "3.0.0" }]);
    installed = [{ id: "com.example.current", version: "3.0.0", status: "missing" }];
    const marketplace = service();
    expect((await marketplace.check()).catalog!.plugins.find((plugin) => plugin.id === "com.example.current")!.installedVersion).toBeUndefined();
    expect(await marketplace.install("com.example.current")).toMatchObject({ accepted: true });
  });

  it("refuses a ZIP that holds another plugin or version than the catalog entry", async () => {
    await serveZips([{ id: "com.example.installed", version: "1.2.0", manifest: { id: "com.example.current", version: "1.2.0" } }]);
    const marketplace = service();
    expect(await marketplace.install("com.example.installed")).toMatchObject({
      accepted: false,
      reason: "The download of com.example.installed 1.2.0 holds com.example.current 1.2.0"
    });
    await serveZips([{ id: "com.example.installed", version: "1.2.0", manifest: { id: "com.example.installed", version: "1.1.0" } }]);
    await marketplace.check({ force: true });
    expect((await marketplace.install("com.example.installed")).reason).toBe("The download of com.example.installed 1.2.0 holds com.example.installed 1.1.0");
    expect(installs).toEqual([]);
  });

  it("doesn't install over a version installed during the download", async () => {
    await serveZips([{ id: "com.example.installed", version: "1.2.0" }]);
    const marketplace = service();
    await marketplace.check();
    const url = "https://plugins.example.test/releases/com.example.installed/1.2.0.zip";
    const bytes = served.get(url) as Buffer;
    served.set(url, {
      delayed: bytes,
      before: () => {
        installed[0].version = "1.3.0";
      }
    });
    expect(await marketplace.install("com.example.installed")).toMatchObject({ accepted: false, reason: "com.example.installed 1.3.0 was installed during the download" });
  });

  it("runs one install at a time", async () => {
    await serveZips([{ id: "com.example.installed", version: "1.2.0" }, { id: "com.example.new", version: "0.1.0" }]);
    const marketplace = service();
    await marketplace.check();
    const order: string[] = [];
    const first = marketplace.install("com.example.installed").then(() => order.push("first"));
    const second = marketplace.install("com.example.new").then(() => order.push("second"));
    await Promise.all([first, second]);
    expect(order).toEqual(["first", "second"]);
    expect(installs.map((install) => install.sourceUrl)).toEqual([
      "https://plugins.example.test/releases/com.example.installed/1.2.0.zip",
      "https://plugins.example.test/releases/com.example.new/0.1.0.zip"
    ]);
  });

  it("leaves out catalog entries it can't read, not the whole catalog", async () => {
    serveCatalog(
      served,
      catalogJson("2026-11-30T12:00:00Z", [null, { id: "com.example.broken" }, { id: "com.example.mixed", versions: [null, { version: "1.0.0" }, version("0.9.0")] }])
    );
    const state = await service().check();
    expect(state.error).toBeUndefined();
    expect(state.catalog!.plugins.map((plugin) => [plugin.id, plugin.available?.version])).toEqual([["com.example.mixed", "0.9.0"]]);
  });

  it("refuses an install that can't be used, isn't newer, or doesn't match the catalog", async () => {
    await serveZips([{ id: "com.example.installed", version: "1.2.0" }]);
    const marketplace = service();
    expect(await marketplace.install("com.example.missing")).toMatchObject({ accepted: false, reason: "com.example.missing isn't in the plugin catalog" });
    expect(await marketplace.install("com.example.java")).toMatchObject({ accepted: false, reason: "No version of com.example.java can be used: 1.0.0 needs Java 99, not 25" });
    expect(await marketplace.install("com.example.current")).toMatchObject({
      accepted: false,
      reason: "com.example.current 3.0.0 is installed, and the catalog has nothing newer this Queryeer can use"
    });

    const url = "https://plugins.example.test/releases/com.example.installed/1.2.0.zip";
    const real = served.get(url) as Buffer;
    served.set(url, Buffer.from("tampered!".padEnd(real.length, "!")));
    expect(await marketplace.install("com.example.installed")).toMatchObject({
      accepted: false,
      reason: "The download of com.example.installed 1.2.0 doesn't match the catalog's sha256"
    });
    served.set(url, Buffer.concat([real, Buffer.from("more")]));
    expect((await marketplace.install("com.example.installed")).reason).toContain(`larger than ${real.length} bytes`);
    served.set(url, real.subarray(0, real.length - 1));
    expect((await marketplace.install("com.example.installed")).reason).toContain("doesn't match the catalog's sha256");
    expect(installs).toEqual([]);
  });

  it("refuses an install when the catalog can't be read", async () => {
    served.clear();
    expect((await service().install("com.example.installed")).reason).toContain("The plugin catalog can't be read: Can't download");
  });
});

describe("backendJavaFeatureVersion", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "queryeer-java-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function javaHome(name: string, version: string): string {
    const home = join(root, name);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "release"), `JAVA_VERSION="${version}"\n`);
    return home;
  }

  it("reads the Java a packaged backend runs, and doesn't guess one from the PATH", () => {
    mkdirSync(join(javaHome(join("resources", "backend", "runtime"), "25.0.1"), "bin"));
    const resources = join(root, "resources");
    expect(backendJavaFeatureVersion(true, resources, {})).toBe(25);
    expect(backendJavaFeatureVersion(true, join(root, "nowhere"), { QUERYEER_RESOURCES_DIR: resources })).toBe(25);
    expect(backendJavaFeatureVersion(true, join(root, "nowhere"), { QUERYEER_JAVA_BIN: join(javaHome("custom", "26"), "bin", "java") })).toBe(26);
    // Without the runtime, or with a bare java, the backend runs the java on the PATH; JAVA_HOME may be another one
    expect(backendJavaFeatureVersion(true, join(root, "nowhere"), { JAVA_HOME: javaHome("jdk", "21.0.2") })).toBeUndefined();
    expect(backendJavaFeatureVersion(true, resources, { QUERYEER_JAVA_BIN: "java", JAVA_HOME: javaHome("jdk", "21.0.2") })).toBeUndefined();
  });

  it("reads QUERYEER_JLINK_HOME in development, and is undefined without a release file", () => {
    expect(backendJavaFeatureVersion(false, undefined, { QUERYEER_JLINK_HOME: javaHome("jlink", "25"), JAVA_HOME: javaHome("jdk", "21") })).toBe(25);
    expect(backendJavaFeatureVersion(false, undefined, { JAVA_HOME: join(root, "empty") })).toBeUndefined();
    expect(backendJavaFeatureVersion(false, undefined, {})).toBeUndefined();
  });
});
