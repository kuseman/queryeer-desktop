import { describe, expect, it, vi } from "vitest";
import { applyQueryHistoryLimits, DEFAULT_QUERY_HISTORY_LIMITS, MAX_AGE_DAYS_SETTING_ID, MAX_ENTRIES_SETTING_ID, queryHistoryLimits } from "./limits";

describe("query history limits", () => {
  it("reads the settings, the default for an unset or odd value", () => {
    expect(queryHistoryLimits(() => undefined)).toEqual(DEFAULT_QUERY_HISTORY_LIMITS);
    const values: Record<string, unknown> = { [MAX_ENTRIES_SETTING_ID]: 50.7, [MAX_AGE_DAYS_SETTING_ID]: 0, "core.queryengine.history.maxPlans": "ten" };
    expect(queryHistoryLimits((id) => values[id])).toEqual({ maxEntries: 50, maxPlans: 100, maxAgeDays: 0, maxPlanMegabytes: 100 });
  });

  it("sends the limits at once and when a setting changes, not when other settings do", async () => {
    const values: Record<string, unknown> = {};
    let listener = () => undefined as void;
    const configure = vi.fn(async () => undefined);
    const stop = applyQueryHistoryLimits({
      isReady: () => true,
      settleMs: 0,
      getValue: (id) => values[id],
      subscribe: (next) => {
        listener = next;
        return { dispose: vi.fn() };
      },
      configure
    });
    expect(configure).toHaveBeenCalledWith(DEFAULT_QUERY_HISTORY_LIMITS);

    values["core.editor.fontSize"] = 14;
    listener();
    expect(configure).toHaveBeenCalledTimes(1);

    values[MAX_AGE_DAYS_SETTING_ID] = 7;
    listener();
    expect(configure).toHaveBeenLastCalledWith({ ...DEFAULT_QUERY_HISTORY_LIMITS, maxAgeDays: 7 });
    stop();
  });

  it("sends nothing before settings have loaded", () => {
    let ready = false;
    let listener = () => undefined as void;
    const configure = vi.fn(async () => undefined);
    applyQueryHistoryLimits({
      isReady: () => ready,
      getValue: (id) => (id === MAX_ENTRIES_SETTING_ID ? 5000 : undefined),
      subscribe: (next) => ((listener = next), { dispose: vi.fn() }),
      configure
    });
    listener();
    expect(configure).not.toHaveBeenCalled();
    ready = true;
    listener();
    expect(configure).toHaveBeenCalledWith({ ...DEFAULT_QUERY_HISTORY_LIMITS, maxEntries: 5000 });
  });

  it("sends a changed limit only once it has stayed the same a while: Settings saves a number while it is typed", () => {
    vi.useFakeTimers();
    try {
      const values: Record<string, unknown> = {};
      let listener = () => undefined as void;
      const configure = vi.fn(async () => undefined);
      const stop = applyQueryHistoryLimits({
        isReady: () => true,
        settleMs: 5000,
        getValue: (id) => values[id],
        subscribe: (next) => ((listener = next), { dispose: vi.fn() }),
        configure
      });
      expect(configure).toHaveBeenCalledTimes(1);
      values[MAX_AGE_DAYS_SETTING_ID] = 3;
      listener();
      vi.advanceTimersByTime(4000);
      values[MAX_AGE_DAYS_SETTING_ID] = 365;
      listener();
      vi.advanceTimersByTime(4000);
      expect(configure).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(configure).toHaveBeenCalledTimes(2);
      expect(configure).toHaveBeenLastCalledWith({ ...DEFAULT_QUERY_HISTORY_LIMITS, maxAgeDays: 365 });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries again after a failure", async () => {
    let listener = () => undefined as void;
    const configure = vi.fn().mockRejectedValueOnce(new Error("main is busy")).mockResolvedValue(undefined);
    const logError = vi.fn();
    applyQueryHistoryLimits({ isReady: () => true, settleMs: 0, getValue: () => undefined, subscribe: (next) => ((listener = next), { dispose: vi.fn() }), configure, logError });
    await Promise.resolve();
    await Promise.resolve();
    expect(logError).toHaveBeenCalled();
    listener();
    expect(configure).toHaveBeenCalledTimes(2);
  });
});
