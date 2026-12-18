import type { QueryHistoryLimits } from "@queryeer/api/shell/QueryHistory.js";

export const MAX_ENTRIES_SETTING_ID = "core.queryengine.history.maxEntries";
export const MAX_PLANS_SETTING_ID = "core.queryengine.history.maxPlans";
export const MAX_AGE_DAYS_SETTING_ID = "core.queryengine.history.maxAgeDays";
export const MAX_PLAN_MEGABYTES_SETTING_ID = "core.queryengine.history.maxPlanMegabytes";

export const DEFAULT_QUERY_HISTORY_LIMITS: QueryHistoryLimits = {
  maxEntries: 1000,
  maxPlans: 100,
  maxAgeDays: 90,
  maxPlanMegabytes: 100
};

/** The limits in the user's settings, each the default when unset or not a number. */
export function queryHistoryLimits(getValue: (settingId: string) => unknown): QueryHistoryLimits {
  const read = (settingId: string, fallback: number) => {
    const value = getValue(settingId);
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  };
  return {
    maxEntries: Math.max(1, read(MAX_ENTRIES_SETTING_ID, DEFAULT_QUERY_HISTORY_LIMITS.maxEntries)),
    maxPlans: read(MAX_PLANS_SETTING_ID, DEFAULT_QUERY_HISTORY_LIMITS.maxPlans),
    maxAgeDays: read(MAX_AGE_DAYS_SETTING_ID, DEFAULT_QUERY_HISTORY_LIMITS.maxAgeDays),
    maxPlanMegabytes: read(MAX_PLAN_MEGABYTES_SETTING_ID, DEFAULT_QUERY_HISTORY_LIMITS.maxPlanMegabytes)
  };
}

/**
 * Sends the limits to the store once settings have loaded and whenever the user changes one; returns a function that
 * stops. Before settings load nothing is sent, so the defaults never stand in for the user's own limits. A failure is
 * logged: the store keeps the limits it had.
 */
export function applyQueryHistoryLimits(deps: {
  isReady: () => boolean;
  /** How long a changed limit must stay the same before it is sent: Settings saves a number while it is typed. */
  settleMs?: number;
  getValue: (settingId: string) => unknown;
  subscribe: (listener: () => void) => { dispose: () => void };
  configure: (limits: QueryHistoryLimits) => Promise<void>;
  logError?: (message: string, error: unknown) => void;
}): () => void {
  const logError = deps.logError ?? ((message, error) => console.error(message, error));
  const settleMs = deps.settleMs ?? 5000;
  let applied: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    timer = undefined;
    const limits = queryHistoryLimits(deps.getValue);
    const key = JSON.stringify(limits);
    if (key === applied) {
      return;
    }
    applied = key;
    deps.configure(limits).catch((error: unknown) => {
      applied = "";
      logError("[queryhistory] Failed to apply the history's limits", error);
    });
  };
  const apply = () => {
    if (!deps.isReady()) {
      return;
    }
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    // The first, once settings have loaded, at once; a change once it has settled
    if (applied === undefined || settleMs <= 0) {
      send();
      return;
    }
    timer = setTimeout(send, settleMs);
  };
  apply();
  const subscription = deps.subscribe(apply);
  return () => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    subscription.dispose();
  };
}
