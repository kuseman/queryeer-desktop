import type { FileEntity } from "@queryeer/api/files/FileEntity";

/**
 * Compares two FileEntity arrays for layout-relevant equality.
 * Ignores per-edit version changes so React can bail out while typing.
 */
export function filesAreStructurallyIdentical(
  prev: readonly FileEntity[],
  next: readonly FileEntity[]
): boolean {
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

/**
 * Whether two file lists look the same in a list of open files (Explorer's workspace): id, URI, type, engine and
 * connection, dirty and disk state, and when it was opened. Metadata and view state are left out: a query run writes the
 * file's metadata (schedule, session), which the list's rows don't show, so it doesn't re-render on every run (#237).
 * What does read metadata, such as a row's tooltip, takes the file from the registry's latest list instead.
 */
export function filesAreIdenticalForList(prev: readonly FileEntity[], next: readonly FileEntity[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a.fileId !== b.fileId || a.uri !== b.uri || a.mimeType !== b.mimeType ||
        a.engineBinding?.engineId !== b.engineBinding?.engineId ||
        a.engineBinding?.connectionId !== b.engineBinding?.connectionId ||
        a.dirtyVsBackend !== b.dirtyVsBackend || a.dirtyVsDisk !== b.dirtyVsDisk ||
        a.diskState !== b.diskState || a.openedAt !== b.openedAt) {
      return false;
    }
  }
  return true;
}
