/**
 * Verifies the plugin catalog's signature: `list.json.sig` signs the exact bytes of `list.json` with Ed25519
 * (queryeer-desktop-plugins specs/catalog-signing.md). A reader trusts nothing in the catalog before it verifies.
 *
 * Node built-ins only: the release's bundle-plugins.mjs runs it directly, and later the app's main process.
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";

export const CATALOG_SIGNATURE_ALGORITHM = "ed25519";

/** A trusted public key: base64 DER SubjectPublicKeyInfo. */
export type TrustedCatalogKey = { keyId: string; publicKey: string };

/**
 * The keys a catalog may be signed with, the same as queryeer-desktop-plugins' shared/catalog-keys.json: the primary,
 * which CI signs with, and the backup, kept offline, which takes over at once if the primary leaks. Rotating a key means
 * adding the new one here in a release before the catalog is signed with it.
 */
export const TRUSTED_CATALOG_KEYS: readonly TrustedCatalogKey[] = [
  { keyId: "catalog-2026-1", publicKey: "MCowBQYDK2VwAyEAFuypJvP3jZy+tIoFBbRqvKh/dY8jSrRmh4aYGWQj3uk=" },
  { keyId: "catalog-2026-2", publicKey: "MCowBQYDK2VwAyEAc7vEbdqNHLqM8I0ILqJQw0bck8WQQjEE3FEm1tV+ob4=" }
];

function publicKey(trusted: TrustedCatalogKey): KeyObject {
  const key = createPublicKey({ key: Buffer.from(trusted.publicKey, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== CATALOG_SIGNATURE_ALGORITHM) {
    throw new Error(`The trusted catalog key ${trusted.keyId} is ${key.asymmetricKeyType}, not ${CATALOG_SIGNATURE_ALGORITHM}`);
  }
  return key;
}

/**
 * Verifies the catalog's exact bytes against the text of its `list.json.sig`. Returns the id of the key that signed it;
 * throws when the signature is malformed, from a key that isn't trusted, or doesn't match the bytes.
 */
export function verifyCatalogSignature(catalogBytes: Uint8Array, signatureText: string, trustedKeys: readonly TrustedCatalogKey[] = TRUSTED_CATALOG_KEYS): string {
  let document: unknown;
  try {
    document = JSON.parse(signatureText);
  } catch {
    throw new Error("The plugin catalog's signature is not JSON");
  }
  const { keyId, algorithm, signature } = (document ?? {}) as Record<string, unknown>;
  if (algorithm !== CATALOG_SIGNATURE_ALGORITHM || typeof keyId !== "string" || typeof signature !== "string") {
    throw new Error(`The plugin catalog's signature is not { keyId, algorithm: "${CATALOG_SIGNATURE_ALGORITHM}", signature }`);
  }
  const trusted = trustedKeys.find((key) => key.keyId === keyId);
  if (!trusted) {
    throw new Error(`The plugin catalog is signed with ${keyId}, which this Queryeer doesn't trust`);
  }
  if (!verify(null, catalogBytes, publicKey(trusted), Buffer.from(signature, "base64"))) {
    throw new Error(`The plugin catalog's signature from ${keyId} doesn't match its content`);
  }
  return keyId;
}
