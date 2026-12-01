import type { MetadataCacheChangedNotification } from "@queryeer/api/backend/Types";
import type { MetadataChangeEvent, PluginMetadataCache } from "@queryeer/api/plugin/MetadataCache";

type ChangeListener = (notification: MetadataCacheChangedNotification) => void;

const listeners = new Set<ChangeListener>();
let unsubscribe: (() => void) | null = null;

/** Every plugin's metadata cache changes (`metadataCache.changed`), from one subscription to the main process: the Metadata panel's. */
export function onAnyMetadataCacheChange(listener: ChangeListener): () => void {
  listeners.add(listener);
  if (unsubscribe === null && typeof window !== "undefined" && typeof window.appShell?.onMetadataCacheChanged === "function") {
    unsubscribe = window.appShell.onMetadataCacheChanged((notification) => {
      for (const current of [...listeners]) {
        try {
          current(notification);
        } catch (error) {
          console.error("[metadata-cache] a change listener failed", error);
        }
      }
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && unsubscribe !== null) {
      unsubscribe();
      unsubscribe = null;
    }
  };
}

/** `context.metadataCache` for one plugin: only its own cache's changes, without `pluginId`. */
export function createPluginMetadataCache(pluginId: string): PluginMetadataCache {
  return {
    onChanged: (listener) => {
      const off = onAnyMetadataCacheChange((notification) => {
        if (notification.pluginId !== pluginId) {
          return;
        }
        const { pluginId: _pluginId, ...event } = notification;
        listener(event satisfies MetadataChangeEvent);
      });
      return { dispose: off };
    }
  };
}
