import type { CommandContextScope } from "@queryeer/api/plugin/Plugin";
import type { ContextChain } from "./context-chain";
import { ContextPriority } from "./context-priority";
import type { ContextValues } from "./context-values";

let chain: ContextChain | null = null;
let unsubscribeChain: (() => void) | undefined;
/** Listeners of the context; also those subscribed before the chain is set. */
const contextListeners = new Set<() => void>();

type PluginScope = {
  values: ContextValues | null;
  /** When it was last activated, in activation order; 0 when never. */
  activatedAt: number;
  unregister?: () => void;
};
/** Plugins' context scopes by id; one created before the chain exists joins it when the chain is set. */
const pluginScopes = new Map<string, PluginScope>();
let activationCount = 0;

/** A plugin's scope id in the chain: core's scope ids ("activeFile", "backend", …) can't be taken. */
function chainId(id: string): string {
  return `plugin:${id}`;
}

export function setCommandContextChain(c: ContextChain): void {
  unsubscribeChain?.();
  for (const scope of pluginScopes.values()) {
    scope.unregister?.();
    scope.unregister = undefined;
  }
  chain = c;
  unsubscribeChain = c.onDidChange(() => {
    for (const listener of [...contextListeners]) {
      listener();
    }
  });
  // In activation order, so the last activated one counts again
  const scopes = [...pluginScopes].sort(([, a], [, b]) => a.activatedAt - b.activatedAt);
  for (const [id, scope] of scopes) {
    joinChain(id, scope);
  }
}

/** Registers the scope once it has values, active when it was activated before; later calls only update it. */
function joinChain(id: string, scope: PluginScope): void {
  if (!chain || scope.values === null) {
    return;
  }
  if (scope.unregister) {
    chain.update(chainId(id), scope.values);
    return;
  }
  scope.unregister = chain.register({ id: chainId(id), priority: ContextPriority.PLUGIN, context: scope.values });
  if (scope.activatedAt > 0) {
    chain.activate(chainId(id));
  }
}

/**
 * A plugin's scope of command context values (`commands.createContextScope`), for a selection in its view. Plugins'
 * scopes sit below core's, so they add keys and never change one core sets; of several, the last activated counts.
 */
export function createCommandContextScope(id: string): CommandContextScope {
  const scopeId = id.trim();
  if (!scopeId) {
    throw new Error("createContextScope requires an id");
  }
  if (pluginScopes.has(scopeId)) {
    throw new Error(`A command context scope with the id ${scopeId} already exists`);
  }
  const scope: PluginScope = { values: null, activatedAt: 0 };
  pluginScopes.set(scopeId, scope);
  let disposed = false;
  return {
    update: (values) => {
      if (disposed) {
        return;
      }
      scope.values = { ...values };
      joinChain(scopeId, scope);
    },
    activate: () => {
      if (disposed) {
        return;
      }
      scope.activatedAt = ++activationCount;
      if (scope.unregister) {
        chain?.activate(chainId(scopeId));
      }
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      pluginScopes.delete(scopeId);
      scope.unregister?.();
    }
  };
}

export function getCommandContext(): ContextValues {
  return chain?.getEffectiveContext() ?? {};
}

export function subscribeCommandContext(listener: () => void): () => void {
  contextListeners.add(listener);
  return () => {
    contextListeners.delete(listener);
  };
}
