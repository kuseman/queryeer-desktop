import { afterEach, describe, expect, it, vi } from "vitest";
import type { MetadataCacheChangedNotification } from "@queryeer/api/backend/Types";
import type { MetadataChangeEvent } from "@queryeer/api/plugin/MetadataCache";
import { createPluginMetadataCache, onAnyMetadataCacheChange } from "./plugin-metadata-cache";

function notification(pluginId: string): MetadataCacheChangedNotification {
  return {
    pluginId,
    connectionId: "c1",
    path: [],
    nodesChanged: true,
    revision: 2,
    status: {
      connectionId: "c1",
      path: [],
      state: "fresh",
      lastCrawl: "succeeded",
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastFailureAt: null,
      nextDueAt: null,
      consecutiveFailures: 0,
      usageScore: 0,
      nodeCount: 1,
      truncated: false,
      revision: 2,
      lastError: null
    }
  };
}

describe("plugin metadata cache", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives a plugin only its own cache's changes, without the plugin id, from one subscription", () => {
    let emit: ((notification: MetadataCacheChangedNotification) => void) | undefined;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((listener: (notification: MetadataCacheChangedNotification) => void) => {
      emit = listener;
      return unsubscribe;
    });
    vi.stubGlobal("window", { appShell: { onMetadataCacheChanged: subscribe } });

    const heard: MetadataChangeEvent[] = [];
    const panel: MetadataCacheChangedNotification[] = [];
    const disposable = createPluginMetadataCache("queryeer.mongodb").onChanged((event) => heard.push(event));
    const offPanel = onAnyMetadataCacheChange((event) => panel.push(event));

    emit!(notification("queryeer.mongodb"));
    emit!(notification("queryeer.kafka"));

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(heard).toHaveLength(1);
    expect(heard[0]).not.toHaveProperty("pluginId");
    expect(heard[0]!.nodesChanged).toBe(true);
    expect(panel.map((event) => event.pluginId)).toEqual(["queryeer.mongodb", "queryeer.kafka"]);

    disposable.dispose();
    expect(unsubscribe).not.toHaveBeenCalled();
    offPanel();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
