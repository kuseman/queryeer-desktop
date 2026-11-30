import { describe, expect, it, vi } from "vitest";
import type { NotificationRequest } from "@queryeer/api/extensions/NotificationExtension";
import { MarketplaceStore } from "./marketplace-store";
import { marketplaceState, plugin } from "./test-fixtures";
import { CHECK_INTERVAL_MS, createUpdateNotifier, FIRST_CHECK_DELAY_MS, scheduleUpdateChecks } from "./plugin";

const kafka = plugin("com.queryeer.kafka", { name: "Kafka", installedVersion: "0.2.0", update: { version: "0.3.0" } });
const mongo = plugin("com.queryeer.mongodb", { name: "MongoDB", installedVersion: "0.1.0", update: { version: "0.2.0" } });

describe("createUpdateNotifier", () => {
  it("tells about a set of updates once, and again when it changes", () => {
    const notified: NotificationRequest[] = [];
    const showUpdates = vi.fn();
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates });

    notify(marketplaceState([kafka]));
    notify(marketplaceState([kafka]));
    expect(notified).toHaveLength(1);
    expect(notified[0]).toMatchObject({ title: "A plugin update is available", message: "Kafka 0.2.0 → 0.3.0", severity: "info" });
    notified[0].actions?.[0].run();
    expect(showUpdates).toHaveBeenCalled();

    notify(marketplaceState([kafka, mongo]));
    expect(notified).toHaveLength(2);
    expect(notified[1]).toMatchObject({ title: "2 plugin updates are available", message: "Kafka 0.2.0 → 0.3.0\nMongoDB 0.1.0 → 0.2.0" });
  });

  it("says nothing on its own when there are no updates or the check failed", () => {
    const notified: NotificationRequest[] = [];
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates: vi.fn() });
    notify(marketplaceState([]));
    notify(null);
    notify(marketplaceState([], { error: "503" }));
    expect(notified).toEqual([]);
  });

  it("always answers the command: the updates again, none, or why the check failed", () => {
    const notified: NotificationRequest[] = [];
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates: vi.fn() });
    notify(marketplaceState([kafka]));
    notify(marketplaceState([kafka]), { always: true });
    notify(marketplaceState([]), { always: true });
    notify({ catalogUrl: "https://plugins.example.test/list.json", error: "The plugin catalog isn't signed" }, { always: true });
    expect(notified.map((notification) => notification.title)).toEqual([
      "A plugin update is available",
      "A plugin update is available",
      "All plugins are up to date",
      "Couldn't check for plugin updates"
    ]);
    expect(notified[3]).toMatchObject({ message: "The plugin catalog isn't signed", severity: "warning" });
  });

  it("doesn't repeat the rest after some were installed, and tells about a newer version", () => {
    const notified: NotificationRequest[] = [];
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates: vi.fn() });
    notify(marketplaceState([kafka, mongo]));
    notify(marketplaceState([mongo]));
    expect(notified).toHaveLength(1);
    notify(marketplaceState([{ ...mongo, update: { version: "0.3.0" } }]));
    expect(notified).toHaveLength(2);
    expect(notified[1].message).toBe("MongoDB 0.1.0 → 0.3.0");
  });

  it("says why the command's check couldn't run at all", () => {
    const notified: NotificationRequest[] = [];
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates: vi.fn(), callError: () => "No handler for marketplace:check" });
    notify(null, { always: true });
    expect(notified[0]).toMatchObject({ title: "Couldn't check for plugin updates", message: "No handler for marketplace:check" });
  });

  it("lists at most five updates", () => {
    const notified: NotificationRequest[] = [];
    const notify = createUpdateNotifier({ notify: (notification) => notified.push(notification), showUpdates: vi.fn() });
    notify(marketplaceState(Array.from({ length: 7 }, (_, i) => plugin(`p${i}`, { name: `P${i}`, installedVersion: "1.0.0", update: { version: "1.1.0" } }))));
    expect(notified[0].message?.split("\n")).toHaveLength(6);
    expect(notified[0].message).toContain("and 2 more");
  });
});

describe("scheduleUpdateChecks", () => {
  function fakeTimers() {
    const timers: { callback: () => void; ms: number; cleared: boolean }[] = [];
    return {
      timers,
      setTimer: (callback: () => void, ms: number) => {
        const timer = { callback, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle: unknown) => {
        (handle as { cleared: boolean }).cleared = true;
      }
    };
  }

  it("checks after the start and then daily, while enabled", async () => {
    const check = vi.fn(async () => marketplaceState([kafka]));
    const store = { check } as unknown as MarketplaceStore;
    const onChecked = vi.fn();
    let enabled = true;
    const { timers, setTimer, clearTimer } = fakeTimers();
    const stop = scheduleUpdateChecks({ store, enabled: () => enabled, onChecked, setTimer, clearTimer });

    expect(timers.map((timer) => timer.ms)).toEqual([FIRST_CHECK_DELAY_MS]);
    expect(check).not.toHaveBeenCalled();
    timers[0].callback();
    await vi.waitFor(() => expect(onChecked).toHaveBeenCalledTimes(1));
    expect(check).toHaveBeenCalledWith(false);
    await vi.waitFor(() => expect(timers.map((timer) => timer.ms)).toEqual([FIRST_CHECK_DELAY_MS, CHECK_INTERVAL_MS]));

    // Turned off: the daily timer keeps running, so turning it on again needs no restart
    enabled = false;
    timers[1].callback();
    await vi.waitFor(() => expect(timers).toHaveLength(3));
    expect(check).toHaveBeenCalledTimes(1);

    stop();
    expect(timers[2].cleared).toBe(true);
    timers[2].callback();
    await Promise.resolve();
    expect(timers).toHaveLength(3);
  });

  it("keeps checking daily after a check that failed", async () => {
    const store = { check: vi.fn(async () => marketplaceState([kafka])) } as unknown as MarketplaceStore;
    const { timers, setTimer, clearTimer } = fakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    scheduleUpdateChecks({
      store,
      enabled: () => true,
      onChecked: () => {
        throw new Error("notifications are gone");
      },
      setTimer,
      clearTimer
    });
    timers[0].callback();
    await vi.waitFor(() => expect(timers.map((timer) => timer.ms)).toEqual([FIRST_CHECK_DELAY_MS, CHECK_INTERVAL_MS]));
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
