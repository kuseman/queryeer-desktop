import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { FileEntity } from "@queryeer/api/files/FileEntity";

/** A bar above the text editor about the file in it, e.g. that no query engine runs it. Core-internal, not plugin API. */
export type EditorNotice = {
  title: string;
  message: string;
  severity: "info" | "warning";
  action?: { label: string; run: () => void };
};

/** Says what notice a file gets; `subscribe` tells when the answer may have changed (e.g. an engine registered). */
export type EditorNoticeProvider = {
  getNotice: (file: Pick<FileEntity, "fileId" | "mimeType" | "engineBinding">) => EditorNotice | undefined;
  subscribe?: (listener: () => void) => () => void;
};

const providers: EditorNoticeProvider[] = [];
const listeners = new Set<() => void>();
const providerSubscriptions = new Map<EditorNoticeProvider, () => void>();
let version = 0;

function changed(): void {
  version++;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function registerEditorNoticeProvider(provider: EditorNoticeProvider): Disposable {
  providers.push(provider);
  const unsubscribe = provider.subscribe?.(changed);
  if (unsubscribe) {
    providerSubscriptions.set(provider, unsubscribe);
  }
  changed();
  return {
    dispose: () => {
      const index = providers.indexOf(provider);
      if (index === -1) {
        return;
      }
      providers.splice(index, 1);
      providerSubscriptions.get(provider)?.();
      providerSubscriptions.delete(provider);
      changed();
    }
  };
}

/** The first provider's notice for the file, or undefined. */
export function getEditorNotice(file: Pick<FileEntity, "fileId" | "mimeType" | "engineBinding"> | undefined): EditorNotice | undefined {
  if (!file) {
    return undefined;
  }
  for (const provider of providers) {
    const notice = provider.getNotice(file);
    if (notice) {
      return notice;
    }
  }
  return undefined;
}

export function subscribeEditorNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getEditorNoticesVersion(): number {
  return version;
}
