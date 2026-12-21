import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_MAX_BYTES,
  SIGNATURE_MAX_BYTES,
  bundleFromCatalog,
  bundledPluginChanges,
  copyBundle,
  javaFeatureVersion,
  readPreviousLock,
  readSignedCatalog,
  readSource,
  reviewBundledPluginChanges,
  selectBundledVersions,
  signatureSource,
  versionProblem,
  type CatalogVersion
} from "../../scripts/bundle-plugins.mjs";
import { parseBundledPluginsLock } from "./plugins/bundled-plugins";

const target = { appVersion: "0.24.0", javaFeatureVersion: 25 };

function version(versionText: string, manifest: Record<string, unknown> = {}, prerelease = false): CatalogVersion {
  return {
    version: versionText,
    prerelease,
    url: `https://example.test/${versionText}.zip`,
    sha256: "0".repeat(64),
    manifest: { frontend: { apiVersion: ">=0.24.0 <1.0.0" }, backend: { minJavaVersion: "25" }, ...manifest }
  };
}

function catalog(plugins: Record<string, CatalogVersion[]>) {
  return { schemaVersion: 1, plugins: Object.entries(plugins).map(([id, versions]) => ({ id, versions })) };
}

describe("versionProblem", () => {
  it("checks the Queryeer range, the Java version and required dependency ranges", () => {
    expect(versionProblem(version("1.0.0"), target)).toBeUndefined();
    expect(versionProblem(version("1.0.0", {}, true), target)).toBe("a prerelease");
    expect(versionProblem(version("1.0.0", { frontend: { apiVersion: ">=0.25.0" } }), target)).toBe("needs Queryeer >=0.25.0, not 0.24.0");
    expect(versionProblem(version("1.0.0", { backend: { minJavaVersion: "25", apiVersion: ">=0.25.0" } }), target)).toBe("needs Queryeer >=0.25.0, not 0.24.0");
    expect(versionProblem(version("1.0.0", { backend: { minJavaVersion: "26" } }), target)).toBe("needs Java 26, not 25");
    expect(versionProblem(version("1.0.0", { backend: { minJavaVersion: "java25" } }), target)).toContain("must be a Java version");
    expect(versionProblem(version("1.0.0", { dependencies: [{ id: "core.settings", version: ">=0.25.0" }] }), target)).toBe(
      "needs core.settings >=0.25.0, not 0.24.0"
    );
    expect(versionProblem(version("1.0.0", { frontend: { apiVersion: "not a range" } }), target)).toContain("can't check the range 'not a range'");
  });

  it("leaves optional dependencies alone, needs required ones bundled (core. ids are Queryeer's), and uses a bundled dependency's version", () => {
    const manifest = { dependencies: ["queryengine.sql.parser", { id: "queryengine.payloadbuilder", version: ">=0.30.0", optional: true }, { id: "com.example.base", version: "^2.0.0" }] };
    const bundled = (base: string | null) => (id: string) => (id === "com.example.base" ? base : id === "queryengine.sql.parser" ? "0.28.0" : undefined);
    expect(versionProblem(version("1.0.0", manifest), target, bundled("2.1.0"))).toBeUndefined();
    expect(versionProblem(version("1.0.0", manifest), target, bundled("1.0.0"))).toBe("needs com.example.base ^2.0.0, not 1.0.0");
    expect(versionProblem(version("1.0.0", manifest), target, bundled(null))).toBe("needs com.example.base, which isn't available");
    // A plain id is required too: since the engines left core (0.29) they aren't Queryeer's own
    expect(versionProblem(version("1.0.0", manifest), target, (id) => (id === "com.example.base" ? "2.1.0" : undefined))).toBe(
      "needs queryengine.sql.parser, which isn't available"
    );
    // An engine's old built-in id means the plugin that took it over
    expect(versionProblem(version("1.0.0", { dependencies: ["core.queryengine.jdbc"] }), target, (id) => (id === "queryengine.jdbc" ? "0.28.0" : undefined))).toBeUndefined();
    expect(versionProblem(version("1.0.0", { dependencies: ["core.queryengine.jdbc", "core.settings"] }), target)).toBe("needs queryengine.jdbc, which isn't available");
  });

  it("checks only the Java version when no release version is given", () => {
    const local = { javaFeatureVersion: 25 };
    expect(versionProblem(version("1.0.0", { frontend: { apiVersion: ">=9.0.0" }, dependencies: [{ id: "core.settings", version: ">=9.0.0" }] }), local)).toBeUndefined();
    expect(versionProblem(version("1.0.0", { backend: { minJavaVersion: "26" } }), local)).toBe("needs Java 26, not 25");
  });
});

describe("selectBundledVersions", () => {
  it("takes each plugin's newest compatible stable version and says which newer ones it passed over", () => {
    const selected = selectBundledVersions(
      catalog({
        "com.example.a": [version("2.1.0-beta.1", {}, true), version("2.0.0", { frontend: { apiVersion: ">=0.25.0" } }), version("1.9.0"), version("1.0.0")],
        "com.example.b": [version("0.1.0")]
      }),
      ["com.example.a", "com.example.b"],
      target
    );

    expect(selected.map((choice) => `${choice.id}@${choice.version}`)).toEqual(["com.example.a@1.9.0", "com.example.b@0.1.0"]);
    expect(selected[0].passedOver).toEqual([{ version: "2.0.0", prerelease: false, reason: "needs Queryeer >=0.25.0, not 0.24.0" }]);
  });

  it("sorts versions itself rather than trusting the catalog's order", () => {
    const selected = selectBundledVersions(catalog({ "com.example.a": [version("1.2.0"), version("1.10.0"), version("1.9.0")] }), ["com.example.a"], target);
    expect(selected[0].version).toBe("1.10.0");
  });

  it("resolves a bundled dependency first and checks against the version it picked", () => {
    const selected = selectBundledVersions(
      catalog({
        "com.example.app": [version("2.0.0", { dependencies: [{ id: "com.example.base", version: "^2.0.0" }] }), version("1.0.0", { dependencies: [{ id: "com.example.base", version: "^1.0.0" }] })],
        "com.example.base": [version("2.0.0", { backend: { minJavaVersion: "26" } }), version("1.5.0")]
      }),
      ["com.example.app", "com.example.base"],
      target
    );

    expect(selected.map((choice) => `${choice.id}@${choice.version}`)).toEqual(["com.example.app@1.0.0", "com.example.base@1.5.0"]);
  });

  it("bundles a dialect only with its engine: plain ids and old engine ids count, and a release fails without the engine", () => {
    const plugins = {
      "com.example.dialect": [version("1.0.0", { dependencies: [{ id: "queryengine.jdbc", version: ">=0.24.0 <1.0.0" }, "queryengine.sql.parser"] })],
      "com.example.old-id": [version("1.0.0", { dependencies: ["core.queryengine.jdbc"] })],
      "queryengine.jdbc": [version("0.28.0")],
      "queryengine.sql.parser": [version("0.28.0")]
    };
    const all = Object.keys(plugins);
    expect(selectBundledVersions(catalog(plugins), all, target).map((choice) => `${choice.id}@${choice.version}`)).toEqual([
      "com.example.dialect@1.0.0",
      "com.example.old-id@1.0.0",
      "queryengine.jdbc@0.28.0",
      "queryengine.sql.parser@0.28.0"
    ]);

    const withoutEngines = ["com.example.dialect", "com.example.old-id"];
    expect(() => selectBundledVersions(catalog(plugins), withoutEngines, target)).toThrow("needs queryengine.jdbc, which isn't available");
    const leftOut: string[] = [];
    expect(selectBundledVersions(catalog(plugins), withoutEngines, { javaFeatureVersion: 25 }, (problem) => leftOut.push(problem))).toEqual([]);
    expect(leftOut).toHaveLength(2);
  });

  it("fails with every plugin that has no compatible version, a missing plugin, and an unknown catalog format", () => {
    expect(() =>
      selectBundledVersions(
        catalog({ "com.example.a": [version("1.0.0", { backend: { minJavaVersion: "26" } }), version("0.9.0-rc.1", {}, true)] }),
        ["com.example.a", "com.example.missing"],
        target
      )
    ).toThrow(
      "Can't bundle the plugins:\n  com.example.a: no version can be bundled (1.0.0 is not compatible: needs Java 26, not 25; 0.9.0-rc.1 is a prerelease)\n  com.example.missing: not in the plugin catalog"
    );
    expect(() => selectBundledVersions({ schemaVersion: 2, plugins: [] }, [], target)).toThrow("The plugin catalog's schemaVersion is 2; this release reads 1");
  });

  it("leaves out what it can't bundle, with the reason, when asked to (a local package)", () => {
    const problems: string[] = [];
    const selected = selectBundledVersions(
      catalog({
        "com.example.a": [version("1.0.0")],
        "com.example.needs-missing": [version("1.0.0", { dependencies: [{ id: "com.example.missing", version: "*" }] })]
      }),
      ["com.example.a", "com.example.missing", "com.example.needs-missing"],
      target,
      (problem) => problems.push(problem)
    );

    expect(selected.map((choice) => choice.id)).toEqual(["com.example.a"]);
    expect(problems).toEqual([
      "com.example.missing: not in the plugin catalog",
      "com.example.needs-missing: no version can be bundled (1.0.0 is not compatible: needs com.example.missing, which isn't available)"
    ]);
  });

  it("fails on bundled plugins that require each other", () => {
    expect(() =>
      selectBundledVersions(
        catalog({
          "com.example.a": [version("1.0.0", { dependencies: [{ id: "com.example.b", version: "*" }] })],
          "com.example.b": [version("1.0.0", { dependencies: [{ id: "com.example.a", version: "*" }] })]
        }),
        ["com.example.a", "com.example.b"],
        target
      )
    ).toThrow(
      "Can't bundle the plugins:\n  com.example.a: no version can be bundled (1.0.0 is not compatible: needs com.example.b, which isn't available)\n  com.example.b: no version can be bundled (1.0.0 is not compatible: needs com.example.a, which isn't available)"
    );
  });

  it("takes an older version of a dependency that doesn't require the plugin back", () => {
    const selected = selectBundledVersions(
      catalog({
        "com.example.a": [version("2.0.0", { dependencies: [{ id: "com.example.b", version: "*" }] })],
        "com.example.b": [version("2.0.0", { dependencies: [{ id: "com.example.a", version: "*" }] }), version("1.0.0")]
      }),
      ["com.example.a", "com.example.b"],
      target
    );

    expect(selected.map((choice) => `${choice.id}@${choice.version}`)).toEqual(["com.example.a@2.0.0", "com.example.b@1.0.0"]);
    expect(selected[1].passedOver).toEqual([{ version: "2.0.0", prerelease: false, reason: "needs com.example.a, and com.example.a needs com.example.b" }]);
  });
});

describe("bundling", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "queryeer-bundle-plugins-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const zipBytes = Buffer.from("PK zip bytes");
  const zipSha = createHash("sha256").update(zipBytes).digest("hex");
  const quiet = () => undefined;

  function catalogWithZip(sha256 = zipSha, size = zipBytes.length) {
    return catalog({ "com.example.a": [{ ...version("1.0.0"), url: "https://example.test/a.zip", sha256, size }] });
  }

  it("downloads each chosen ZIP, checks it and writes a lock the app reads", async () => {
    const outDir = join(root, "bundled");
    mkdirSync(outDir);
    writeFileSync(join(outDir, "stale.zip"), "old");

    const plugins = await bundleFromCatalog({ catalog: catalogWithZip(), ids: ["com.example.a"], target, outDir, read: async () => zipBytes, log: quiet });

    expect(plugins).toEqual([{ id: "com.example.a", version: "1.0.0", file: "com.example.a-1.0.0.zip", sha256: zipSha, url: "https://example.test/a.zip" }]);
    expect(readdirSync(outDir).sort()).toEqual(["bundled-plugins.lock.json", "com.example.a-1.0.0.zip"]);
    expect(parseBundledPluginsLock(readFileSync(join(outDir, "bundled-plugins.lock.json"), "utf8")).plugins).toEqual(plugins);
  });

  it("fails on a ZIP that doesn't match the catalog", async () => {
    const outDir = join(root, "bundled");
    await expect(bundleFromCatalog({ catalog: catalogWithZip("f".repeat(64)), ids: ["com.example.a"], target, outDir, read: async () => zipBytes, log: quiet })).rejects.toThrow(
      "doesn't match the catalog's sha256"
    );
    await expect(bundleFromCatalog({ catalog: catalogWithZip(zipSha, 1), ids: ["com.example.a"], target, outDir, read: async () => zipBytes, log: quiet })).rejects.toThrow(
      "the catalog says 1"
    );
  });

  it("copies a bundle staged before after checking it again", async () => {
    const staged = join(root, "staged");
    await bundleFromCatalog({ catalog: catalogWithZip(), ids: ["com.example.a"], target, outDir: staged, read: async () => zipBytes, log: quiet });
    const outDir = join(root, "bundled");

    expect(copyBundle({ sourceDir: staged, ids: ["com.example.a"], outDir, log: quiet }).map((plugin) => plugin.version)).toEqual(["1.0.0"]);
    expect(readdirSync(outDir).sort()).toEqual(["bundled-plugins.lock.json", "com.example.a-1.0.0.zip"]);

    expect(() => copyBundle({ sourceDir: staged, ids: ["com.example.a", "com.example.b"], outDir, log: quiet })).toThrow(
      "bundles com.example.a, but bundled-plugins.json lists com.example.a, com.example.b"
    );
    writeFileSync(join(staged, "com.example.a-1.0.0.zip"), "tampered");
    expect(() => copyBundle({ sourceDir: staged, ids: ["com.example.a"], outDir, log: quiet })).toThrow("doesn't match its sha256");
  });

  it("records the key that signed the catalog in the lock, and a release copies only a bundle from a signed catalog", async () => {
    const signed = join(root, "signed");
    const unsigned = join(root, "unsigned");
    await bundleFromCatalog({ catalog: catalogWithZip(), ids: ["com.example.a"], target, outDir: signed, signedBy: "catalog-2026-1", read: async () => zipBytes, log: quiet });
    await bundleFromCatalog({ catalog: catalogWithZip(), ids: ["com.example.a"], target, outDir: unsigned, read: async () => zipBytes, log: quiet });
    expect(JSON.parse(readFileSync(join(signed, "bundled-plugins.lock.json"), "utf8")).catalog).toEqual({ keyId: "catalog-2026-1" });
    expect(JSON.parse(readFileSync(join(unsigned, "bundled-plugins.lock.json"), "utf8")).catalog).toBeUndefined();

    const outDir = join(root, "bundled");
    copyBundle({ sourceDir: signed, ids: ["com.example.a"], outDir, requireSigned: true, log: quiet });
    expect(JSON.parse(readFileSync(join(outDir, "bundled-plugins.lock.json"), "utf8")).catalog).toEqual({ keyId: "catalog-2026-1" });
    expect(() => copyBundle({ sourceDir: unsigned, ids: ["com.example.a"], outDir, requireSigned: true, log: quiet })).toThrow(
      "wasn't picked from a signed plugin catalog"
    );
    expect(copyBundle({ sourceDir: unsigned, ids: ["com.example.a"], outDir, log: quiet })).toHaveLength(1);
  });
});

describe("the signed catalog", () => {
  const catalogUrl = "https://example.test/catalog/list.json";
  const catalogBytes = Buffer.from(JSON.stringify(catalog({ "com.example.a": [version("1.0.0")] })));
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const trustedKeys = [{ keyId: "catalog-test-1", publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") }];
  const signature = JSON.stringify({ keyId: "catalog-test-1", algorithm: "ed25519", signature: sign(null, catalogBytes, privateKey).toString("base64") });

  function reader(files: Record<string, string | Buffer>) {
    const reads: { source: string; maxBytes?: number }[] = [];
    const read = async (source: string, options?: { maxBytes?: number }) => {
      reads.push({ source, maxBytes: options?.maxBytes });
      if (!(source in files)) {
        throw new Error(`Can't download ${source}: 404 Not Found`);
      }
      return Buffer.from(files[source]);
    };
    return { read, reads };
  }

  it("reads list.json.sig next to the catalog, both capped, and returns the catalog with its key", async () => {
    const { read, reads } = reader({ [catalogUrl]: catalogBytes, [`${catalogUrl}.sig`]: signature });
    const { catalog: signed, keyId } = await readSignedCatalog(catalogUrl, { read, trustedKeys });

    expect(keyId).toBe("catalog-test-1");
    expect((signed as { plugins: { id: string }[] }).plugins.map((plugin) => plugin.id)).toEqual(["com.example.a"]);
    expect(reads).toEqual([
      { source: catalogUrl, maxBytes: CATALOG_MAX_BYTES },
      { source: `${catalogUrl}.sig`, maxBytes: SIGNATURE_MAX_BYTES }
    ]);
  });

  it("refuses a catalog without a signature, a changed catalog and one signed by a key it doesn't trust", async () => {
    await expect(readSignedCatalog(catalogUrl, { read: reader({ [catalogUrl]: catalogBytes }).read, trustedKeys })).rejects.toThrow(
      "The plugin catalog isn't signed: Can't download https://example.test/catalog/list.json.sig: 404"
    );
    const changed = Buffer.from(catalogBytes.toString().replace("1.0.0", "1.0.1"));
    const changedReader = reader({ [catalogUrl]: changed, [`${catalogUrl}.sig`]: signature });
    await expect(readSignedCatalog(catalogUrl, { read: changedReader.read, trustedKeys, retryDelayMs: 0 })).rejects.toThrow("doesn't match its content");
    expect(changedReader.reads).toHaveLength(6);
    await expect(readSignedCatalog(catalogUrl, { read: reader({ [catalogUrl]: catalogBytes, [`${catalogUrl}.sig`]: signature }).read, retryDelayMs: 0 })).rejects.toThrow(
      "which this Queryeer doesn't trust"
    );
  });

  it("reads the catalog and its signature again when a cache served them from different publishes", async () => {
    const stale = Buffer.from(catalogBytes.toString().replace("1.0.0", "0.9.0"));
    let catalogReads = 0;
    const read = async (source: string) => (source.endsWith(".sig") ? Buffer.from(signature) : ++catalogReads === 1 ? stale : catalogBytes);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect((await readSignedCatalog(catalogUrl, { read, trustedKeys, retryDelayMs: 0 })).keyId).toBe("catalog-test-1");
      expect(catalogReads).toBe(2);
    } finally {
      warn.mockRestore();
    }
  });

  it("reads an unsigned catalog only when asked to, without reading a signature", async () => {
    const { read, reads } = reader({ [catalogUrl]: catalogBytes });
    expect((await readSignedCatalog(catalogUrl, { read, unsigned: true })).keyId).toBeNull();
    expect(reads.map((item) => item.source)).toEqual([catalogUrl]);
  });

  it("finds the signature next to a URL, a file: URL or a path", () => {
    expect(signatureSource("https://example.test/catalog/list.json?x=1")).toBe("https://example.test/catalog/list.json.sig?x=1");
    expect(signatureSource("file:///tmp/list.json")).toBe("file:///tmp/list.json.sig");
    expect(signatureSource("C:\\catalog\\list.json")).toBe("C:\\catalog\\list.json.sig");
  });
});

describe("readSource", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "queryeer-read-source-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it("refuses http, so nothing read can be changed in transit", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(readSource("http://example.test/list.json")).rejects.toThrow("only https URLs are read");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a file larger than the limit", async () => {
    const path = join(root, "list.json");
    writeFileSync(path, "0123456789");
    expect((await readSource(path, { maxBytes: 10 })).toString()).toBe("0123456789");
    await expect(readSource(path, { maxBytes: 9 })).rejects.toThrow("larger than 9 bytes");
  });

  it("stops a download at the limit, by its Content-Length or its body, without trying again", async () => {
    const fetch = vi.fn(async () => new Response("0123456789", { headers: { "content-length": "10" } }));
    vi.stubGlobal("fetch", fetch);
    expect((await readSource("https://example.test/a.zip", { maxBytes: 10 })).toString()).toBe("0123456789");
    await expect(readSource("https://example.test/a.zip", { maxBytes: 9 })).rejects.toThrow("larger than 9 bytes");
    expect(fetch).toHaveBeenCalledTimes(2);

    // No Content-Length: the body is counted as it arrives
    const stream = () => new ReadableStream({ start: (controller) => (controller.enqueue(new TextEncoder().encode("0123456789")), controller.close()) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(stream())));
    await expect(readSource("https://example.test/a.zip", { maxBytes: 9 })).rejects.toThrow("larger than 9 bytes");
  });

  it("refuses a redirect away from https, and tries a failed download again but not a refused one", async () => {
    const redirected = Object.defineProperty(new Response("{}"), "url", { value: "http://example.test/list.json" });
    const fetch = vi.fn(async () => redirected);
    vi.stubGlobal("fetch", fetch);
    await expect(readSource("https://example.test/list.json")).rejects.toThrow("redirects to http://example.test/list.json, which isn't https");
    expect(fetch).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    try {
      const failing = vi.fn(async () => new Response("busy", { status: 503, statusText: "Service Unavailable" }));
      vi.stubGlobal("fetch", failing);
      const result = expect(readSource("https://example.test/list.json")).rejects.toThrow("503 Service Unavailable");
      await vi.runAllTimersAsync();
      await result;
      expect(failing).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a file: URL whatever its case", async () => {
    const path = join(root, "list.json");
    writeFileSync(path, "{}");
    expect((await readSource(pathToFileURL(path).href.replace(/^file:/, "FILE:"))).toString()).toBe("{}");
  });

  it("limits a ZIP to the catalog's size", async () => {
    const reads: (number | undefined)[] = [];
    const zipBytes = Buffer.from("PK zip bytes");
    const zipCatalog = catalog({ "com.example.a": [{ ...version("1.0.0"), sha256: createHash("sha256").update(zipBytes).digest("hex"), size: zipBytes.length }] });
    await bundleFromCatalog({
      catalog: zipCatalog,
      ids: ["com.example.a"],
      target,
      outDir: join(root, "bundled"),
      read: async (_source, options) => (reads.push(options?.maxBytes), zipBytes),
      log: () => undefined
    });
    expect(reads).toEqual([zipBytes.length]);
  });
});

describe("bundledPluginChanges", () => {
  const locked = (id: string, version: string, sha256 = "a".repeat(64)) => ({ id, version, file: `${id}-${version}.zip`, sha256 });

  it("marks each bundled plugin against the previous release's lock", () => {
    const previous = [locked("com.example.same", "1.0.0"), locked("com.example.updated", "1.0.0"), locked("com.example.swapped", "1.0.0"), locked("com.example.gone", "1.0.0")];
    const current = [locked("com.example.same", "1.0.0"), locked("com.example.updated", "1.1.0"), locked("com.example.swapped", "1.0.0", "b".repeat(64)), locked("com.example.new", "0.1.0")];

    const { rows, removed } = bundledPluginChanges(previous, current);

    expect(rows.map((row) => `${row.id}: ${row.change}`)).toEqual([
      "com.example.same: unchanged",
      "com.example.updated: updated from 1.0.0",
      "com.example.swapped: **CHANGED: a different ZIP under the same version**",
      "com.example.new: new"
    ]);
    expect(removed).toEqual(["com.example.gone"]);
  });

  it("marks a downgrade, which an older but validly signed catalog would cause", () => {
    const { rows } = bundledPluginChanges([locked("com.example.a", "1.2.0")], [locked("com.example.a", "1.0.0")]);
    expect(rows).toEqual([{ id: "com.example.a", version: "1.0.0", kind: "downgraded", change: "**DOWNGRADED from 1.2.0**" }]);
  });

  it("says the changes are unknown without a previous lock", () => {
    expect(bundledPluginChanges(null, [locked("com.example.a", "1.0.0")])).toEqual({
      rows: [{ id: "com.example.a", version: "1.0.0", kind: "unknown", change: "unknown" }],
      removed: []
    });
  });

  it("fails a release on a different ZIP under a released version, and warns about downgrades and unknown changes", () => {
    const previous = { plugins: [locked("com.example.swapped", "1.0.0"), locked("com.example.down", "2.0.0")] };
    const changes = bundledPluginChanges(previous.plugins, [locked("com.example.swapped", "1.0.0", "b".repeat(64)), locked("com.example.down", "1.0.0")]);

    expect(reviewBundledPluginChanges(changes, previous, true)).toEqual({
      errors: ["com.example.swapped 1.0.0 is a different ZIP than the previous release bundled under the same version"],
      warnings: ["com.example.down is downgraded to 1.0.0 since the previous release"]
    });
    // A local package only warns
    expect(reviewBundledPluginChanges(changes, previous, false).errors).toEqual([]);
    expect(reviewBundledPluginChanges(bundledPluginChanges(null, []), { plugins: null, reason: "404 Not Found" }, true).warnings).toEqual([
      "The changes since the previous release are unknown: 404 Not Found"
    ]);
  });

  it("reads the previous release's lock, or says why it can't", async () => {
    const lock = JSON.stringify({ schemaVersion: 1, plugins: [locked("com.example.a", "1.0.0")] });
    expect((await readPreviousLock("lock", async () => Buffer.from(lock))).plugins).toHaveLength(1);
    expect(await readPreviousLock("lock", async () => Buffer.from('{"schemaVersion":2}'))).toEqual({ plugins: null, reason: "lock must have schemaVersion 1 and a plugins array" });
    expect(await readPreviousLock("lock", async () => Promise.reject(new Error("404 Not Found")))).toEqual({ plugins: null, reason: "404 Not Found" });
  });
});

describe("the command", () => {
  const script = fileURLToPath(new URL("../../scripts/bundle-plugins.mjs", import.meta.url));
  const run = (env: Record<string, string>) => {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("QUERYEER_")));
    return spawnSync(process.execPath, [script, "--out", join(tmpdir(), "queryeer-bundle-plugins-refused")], { encoding: "utf8", env: { ...inherited, ...env } });
  };

  it("refuses an unsigned catalog and skipping the plugins in a release", () => {
    const unsigned = run({ QUERYEER_RELEASE_VERSION: "0.25.0", QUERYEER_UNSIGNED_PLUGIN_CATALOG: "true" });
    expect(unsigned.status).toBe(1);
    expect(unsigned.stderr).toContain("a release bundles only from a signed catalog");
    const skipped = run({ QUERYEER_RELEASE_VERSION: "0.25.0", QUERYEER_SKIP_BUNDLED_PLUGINS: "true" });
    expect(skipped.status).toBe(1);
    expect(skipped.stderr).toContain("a release always bundles its plugins");
  });
});

describe("javaFeatureVersion", () => {
  it("reads the feature version from the runtime's release file", () => {
    const javaHome = mkdtempSync(join(tmpdir(), "queryeer-java-"));
    try {
      writeFileSync(join(javaHome, "release"), 'IMPLEMENTOR="Azul Systems, Inc."\nJAVA_VERSION="25.0.5"\n');
      expect(javaFeatureVersion(javaHome)).toBe(25);
      expect(() => javaFeatureVersion(join(javaHome, "missing"))).toThrow("No Java runtime");
    } finally {
      rmSync(javaHome, { recursive: true, force: true });
    }
  });
});
