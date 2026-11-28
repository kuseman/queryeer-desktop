import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TRUSTED_CATALOG_KEYS, verifyCatalogSignature, type TrustedCatalogKey } from "./catalog-signature";

function keyPair(keyId: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const trusted: TrustedCatalogKey = { keyId, publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
  const signatureOf = (bytes: Buffer) => JSON.stringify({ keyId, algorithm: "ed25519", signature: sign(null, bytes, privateKey).toString("base64") });
  return { trusted, signatureOf };
}

const catalog = Buffer.from('{\n  "schemaVersion": 1,\n  "plugins": []\n}\n');
const primary = keyPair("catalog-test-1");
const backup = keyPair("catalog-test-2");
const trustedKeys = [primary.trusted, backup.trusted];

describe("verifyCatalogSignature", () => {
  it("accepts a catalog signed by the primary or the backup key", () => {
    expect(verifyCatalogSignature(catalog, primary.signatureOf(catalog), trustedKeys)).toBe("catalog-test-1");
    expect(verifyCatalogSignature(catalog, backup.signatureOf(catalog), trustedKeys)).toBe("catalog-test-2");
  });

  it("refuses a catalog changed after signing, even by one byte", () => {
    const signature = primary.signatureOf(catalog);
    expect(() => verifyCatalogSignature(Buffer.from(catalog.toString().replace("[]", "[ ]")), signature, trustedKeys)).toThrow("doesn't match its content");
  });

  it("refuses another key under a trusted key id, and a key id it doesn't trust", () => {
    const impostor = keyPair("catalog-test-1");
    expect(() => verifyCatalogSignature(catalog, impostor.signatureOf(catalog), trustedKeys)).toThrow("doesn't match its content");
    const stranger = keyPair("someone-else");
    expect(() => verifyCatalogSignature(catalog, stranger.signatureOf(catalog), trustedKeys)).toThrow("signed with someone-else, which this Queryeer doesn't trust");
  });

  it("refuses a malformed signature", () => {
    expect(() => verifyCatalogSignature(catalog, "not json", trustedKeys)).toThrow("not JSON");
    expect(() => verifyCatalogSignature(catalog, "null", trustedKeys)).toThrow("is not { keyId");
    const rsa = JSON.stringify({ ...JSON.parse(primary.signatureOf(catalog)), algorithm: "rsa" });
    expect(() => verifyCatalogSignature(catalog, rsa, trustedKeys)).toThrow("is not { keyId");
  });

  it("refuses a trusted key that isn't Ed25519", () => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const ec = { keyId: "catalog-test-1", publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
    expect(() => verifyCatalogSignature(catalog, primary.signatureOf(catalog), [ec])).toThrow("is ec, not ed25519");
  });

  it("verifies a catalog the plugin repository published, with the built-in keys", () => {
    // fixtures/catalog-signature: list.json and list.json.sig as published, kept byte for byte (.gitattributes)
    const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "catalog-signature");
    const published = readFileSync(join(fixtures, "list.json"));
    const signature = readFileSync(join(fixtures, "list.json.sig"), "utf8");
    expect(verifyCatalogSignature(published, signature)).toBe("catalog-2026-1");
    expect(() => verifyCatalogSignature(Buffer.concat([published, Buffer.from(" ")]), signature)).toThrow("doesn't match its content");
  });

  it("trusts by default the primary and the backup catalog key, both Ed25519", () => {
    expect(TRUSTED_CATALOG_KEYS.map((key) => key.keyId)).toEqual(["catalog-2026-1", "catalog-2026-2"]);
    expect(() => verifyCatalogSignature(catalog, primary.signatureOf(catalog))).toThrow("signed with catalog-test-1, which this Queryeer doesn't trust");
    for (const key of TRUSTED_CATALOG_KEYS) {
      const forged = JSON.stringify({ keyId: key.keyId, algorithm: "ed25519", signature: Buffer.alloc(64).toString("base64") });
      expect(() => verifyCatalogSignature(catalog, forged)).toThrow(`signature from ${key.keyId} doesn't match`);
    }
  });
});
