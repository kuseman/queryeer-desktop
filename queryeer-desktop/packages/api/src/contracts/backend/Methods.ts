export type BackendRequestMethod =
  | "backend.handshake"
  | "backend.runtimeStatus"
  | "security.session.open"
  | "security.session.close"
  | "security.vault.changed"
  | "health.ping"
  | "queryengine.execute"
  | "queryengine.cancel"
  | "queryengine.largeValue.read"
  | "queryengine.invoke"
  | "plugin.invoke"
  | "file.open"
  | "file.close"
  | "about.pluginChangelogs"
  | "metadataCache.list"
  | "metadataCache.refresh"
  | "metadataCache.clear"
  | "metadataCache.setPaused";

export type BackendNotificationMethod =
  | "queryengine.progress"
  | "queryengine.chunkStart"
  | "queryengine.chunkRows"
  | "queryengine.completed"
  | "queryengine.failed"
  | "file.change"
  | "settings.module.changed"
  | "metadataCache.changed";
