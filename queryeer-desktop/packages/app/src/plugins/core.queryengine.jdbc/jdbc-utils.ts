import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { SecretRefValue } from "@queryeer/api/security/Security";

// Small helpers of the JDBC plugin's own. Copies of core's, which a separate package can't import.

/** For a React effect: `useEffect(() => disposeOnCleanup(registry.subscribe(...)), deps)`. */
export function disposeOnCleanup(disposable: Disposable): () => void {
  return () => disposable.dispose();
}

/** Which registration owns each key of a map that `setDisposable` writes to. */
const owners = new WeakMap<Map<unknown, unknown>, Map<unknown, object>>();

/**
 * Sets `map[key] = value`. Disposing deletes the key, unless a later registration replaced it: a contribution
 * registered again under the same id belongs to that later registration, even when it is the same object.
 */
export function setDisposable<K, V>(map: Map<K, V>, key: K, value: V): Disposable {
  let keyOwners = owners.get(map as Map<unknown, unknown>);
  if (!keyOwners) {
    keyOwners = new Map();
    owners.set(map as Map<unknown, unknown>, keyOwners);
  }
  const token = {};
  map.set(key, value);
  keyOwners.set(key, token);
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      if (keyOwners.get(key) !== token || map.get(key) !== value) {
        return;
      }
      keyOwners.delete(key);
      map.delete(key);
    }
  };
}

/** Whether two file lists are the same entities field by field, so a subscriber can keep its previous list. */
export function filesAreStructurallyIdentical(prev: readonly FileEntity[], next: readonly FileEntity[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a.fileId !== b.fileId || a.uri !== b.uri || a.mimeType !== b.mimeType ||
        a.editorId !== b.editorId || a.engineBinding !== b.engineBinding ||
        a.dirtyVsBackend !== b.dirtyVsBackend || a.dirtyVsDisk !== b.dirtyVsDisk ||
        a.diskState !== b.diskState ||
        a.backupUri !== b.backupUri || a.hasRecoveredBackup !== b.hasRecoveredBackup ||
        a.runtimeViewState !== b.runtimeViewState ||
        a.persistentViewState !== b.persistentViewState ||
        a.openedAt !== b.openedAt || a.metadata !== b.metadata) {
      return false;
    }
  }
  return true;
}

/** A stored `{ secretRef }` (a password in the security vault), or undefined for anything else. */
export function parseSecretRefValue(value: unknown): SecretRefValue | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const secretRef = (value as Record<string, unknown>).secretRef;
  return typeof secretRef === "string" && secretRef.trim() ? { secretRef: secretRef.trim() } : undefined;
}
