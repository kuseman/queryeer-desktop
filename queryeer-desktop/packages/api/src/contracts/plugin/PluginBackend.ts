import type { BackendGatewayState } from "../backend/Gateway.js";
import type { Disposable } from "../editor/EditorApi.js";

/** Options for {@link PluginBackend.invoke}. */
export type PluginBackendInvokeOptions = {
  /** Don't ask the user to unlock a locked vault; reject instead, unless it can be unlocked without asking. */
  silent?: boolean;
  /** How long to wait for the backend's answer, in milliseconds. Default 10 000. The backend action is not cancelled when it runs out. */
  timeoutMs?: number;
  /**
   * Stops waiting when aborted: the call rejects at once with code `ABORTED` (and `name` `AbortError`), and what the
   * backend answers later is dropped. Like `timeoutMs`, the backend action itself isn't cancelled. Since 0.26.0.
   */
  signal?: AbortSignal;
};

/**
 * What {@link PluginBackend.invoke} rejects with: an `Error` with the backend's message and its error code, e.g.
 * `VALIDATION` (the handler threw `IllegalArgumentException`), `ACTION_NOT_FOUND` (no such action, e.g. an older
 * plugin backend), `INTERNAL`, `TIMEOUT`, or `ABORTED` (the `signal` aborted).
 */
export type PluginBackendError = Error & { code?: string };

/**
 * The plugin's own backend: actions its backend registered with `context.actions().register(action, handler)`
 * (`PluginActionRegistry`). For a plugin's views, settings and dialogs that need its backend without a query engine.
 * The frontend and backend must share a plugin id, as an external plugin's `plugin.json` gives both. Since 0.23.0:
 * a plugin whose `apiVersion` also allows older Queryeer versions checks that `context.backend` exists.
 */
export type PluginBackend = {
  /**
   * Calls the backend action `action` of this plugin with `payload` and resolves to what the handler returns
   * (`undefined` for `null`). Secret references in the payload (`{ secretRef }`) reach the handler as they are; the
   * handler resolves them with `ConfigService.materializeSecrets`, and when the vault is locked this asks the user to
   * unlock it and calls again (not with `silent`). Rejects with a {@link PluginBackendError} when the handler throws,
   * the action doesn't exist, the call times out, or the backend isn't running yet (`BackendNotReadyError`, without
   * waiting for it to start; since 0.26.0 its code is `BACKEND_NOT_READY`, which `isBackendNotReadyError` checks).
   */
  invoke: <TResult = unknown>(action: string, payload?: unknown, options?: PluginBackendInvokeOptions) => Promise<TResult>;
  /**
   * The state of Queryeer's backend, which runs every plugin's backend and the query engines: `starting`, `healthy`
   * or `unavailable`. Calls and queries work while it is `healthy`. Rejects only when the app can't answer. Since 0.27.
   */
  getState: () => Promise<BackendGatewayState>;
  /**
   * Calls `listener` with the backend's state when it changes, e.g. to load again what failed while the backend
   * restarted (`healthy` after another state). The first call can repeat the current state. Since 0.27.
   */
  onStateChanged: (listener: (state: BackendGatewayState) => void) => Disposable;
};
