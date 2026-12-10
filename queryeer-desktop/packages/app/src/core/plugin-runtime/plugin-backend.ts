import { BackendNotReadyError } from "@queryeer/api/backend/BackendNotReadyError";
import type { PluginBackend, PluginBackendError, PluginBackendInvokeOptions } from "@queryeer/api/plugin/PluginBackend";
import { getCoreSecurityService } from "../../plugins/core.security/service";
import { getBackendStatusService } from "../../renderer/shell/backend-status-service";

/** `context.backend` for one plugin: its calls reach only that plugin's backend actions (`plugin.invoke`). */
export function createPluginBackend(pluginId: string): PluginBackend {
  const invoke = async <TResult>(action: string, payload?: unknown, options?: PluginBackendInvokeOptions): Promise<TResult> => {
    const status = await window.appShell.getBackendStatus();
    if (status.state !== "healthy") {
      throw new BackendNotReadyError();
    }
    const call = async () => {
      const response = await window.appShell.invokeBackendPlugin(
        { pluginId, action, ...(payload !== undefined ? { payload } : {}) },
        options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined
      );
      if (response.error?.code === "SECURITY_SESSION_CLOSED") {
        // withVaultRetry asks to unlock the vault and calls again
        throw new Error(`SECURITY_SESSION_CLOSED: ${response.error.message}`);
      }
      return response;
    };
    const security = getCoreSecurityService();
    const response = security ? await security.withVaultRetry(call, { interactive: !options?.silent }) : await call();
    if (response.error) {
      const error: PluginBackendError = new Error(response.error.message);
      error.code = response.error.code;
      throw error;
    }
    return (response.result ?? undefined) as TResult;
  };
  return {
    getState: async () => (await window.appShell.getBackendStatus()).state,
    onStateChanged: (listener) => {
      // The status changes with every ping; a plugin hears only when the state changes
      let previous: string | undefined;
      const unsubscribe = getBackendStatusService().subscribe((status) => {
        if (status.state === previous) {
          return;
        }
        previous = status.state;
        listener(status.state);
      });
      return { dispose: unsubscribe };
    },
    invoke: <TResult>(action: string, payload?: unknown, options?: PluginBackendInvokeOptions): Promise<TResult> => {
      const signal = options?.signal;
      if (!signal) {
        return invoke<TResult>(action, payload, options);
      }
      if (signal.aborted) {
        return Promise.reject(abortError());
      }
      // Stops waiting, not the backend action: what it answers after the abort is dropped
      return new Promise<TResult>((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener("abort", onAbort, { once: true });
        invoke<TResult>(action, payload, options).then(
          (result) => {
            signal.removeEventListener("abort", onAbort);
            resolve(result);
          },
          (error: unknown) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          }
        );
      });
    }
  };
}

function abortError(): PluginBackendError {
  const error: PluginBackendError = new Error("The call was aborted");
  error.name = "AbortError";
  error.code = "ABORTED";
  return error;
}
