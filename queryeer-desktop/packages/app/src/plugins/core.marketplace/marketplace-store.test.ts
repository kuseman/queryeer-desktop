import { describe, expect, it, vi } from "vitest";
import { marketplaceState, plugin } from "./test-fixtures";
import { MarketplaceStore, pluginsNotInstalled, pluginsWithUpdates, updatesKey, type MarketplaceBridge } from "./marketplace-store";

const updated = plugin("com.example.a", { installedVersion: "1.0.0", available: { version: "1.1.0" }, update: { version: "1.1.0" } });
const current = plugin("com.example.b", { installedVersion: "2.0.0", available: { version: "2.0.0" } });
const notInstalled = plugin("com.example.c", { available: { version: "0.1.0" } });

function bridge(overrides: Partial<MarketplaceBridge> = {}): MarketplaceBridge {
  return {
    getMarketplaceState: vi.fn(async () => marketplaceState([updated, current, notInstalled])),
    checkMarketplace: vi.fn(async () => marketplaceState([updated, current, notInstalled])),
    installFromMarketplace: vi.fn(async () => ({ accepted: true, restartRequired: true })),
    ...overrides
  };
}

describe("MarketplaceStore", () => {
  it("loads and checks the catalog, telling its listeners", async () => {
    const main = bridge();
    const store = new MarketplaceStore(() => main);
    const listener = vi.fn();
    store.subscribe(listener);

    await store.load();
    expect(main.getMarketplaceState).toHaveBeenCalled();
    expect(store.getSnapshot().state?.catalog?.plugins).toHaveLength(3);

    const checking = store.check(true);
    expect(store.getSnapshot().checking).toBe(true);
    await checking;
    expect(main.checkMarketplace).toHaveBeenCalledWith({ force: true });
    expect(store.getSnapshot().checking).toBe(false);
    expect(listener).toHaveBeenCalled();
  });

  it("keeps the state and records the error when the main process can't be reached", async () => {
    const main = bridge();
    const store = new MarketplaceStore(() => main);
    await store.load();
    main.checkMarketplace = vi.fn(async () => {
      throw new Error("IPC failed");
    });
    expect(await store.check()).toBeNull();
    expect(store.getSnapshot()).toMatchObject({ checking: false, callError: "IPC failed" });
    expect(store.getSnapshot().state?.catalog?.plugins).toHaveLength(3);
  });

  it("marks a plugin as installing until it is done, then reads the state again", async () => {
    let finish: (value: { accepted: boolean; restartRequired: boolean }) => void = () => undefined;
    const main = bridge({ installFromMarketplace: vi.fn(() => new Promise<{ accepted: boolean; restartRequired: boolean }>((resolve) => (finish = resolve))) });
    const store = new MarketplaceStore(() => main);

    const installing = store.install("com.example.a");
    expect(store.getSnapshot().installingIds).toEqual(["com.example.a"]);
    finish({ accepted: true, restartRequired: true });
    expect(await installing).toEqual({ accepted: true, restartRequired: true });
    expect(store.getSnapshot().installingIds).toEqual([]);
    expect(main.getMarketplaceState).toHaveBeenCalled();
  });

  it("turns a failed install call into a refused result", async () => {
    const store = new MarketplaceStore(() =>
      bridge({
        installFromMarketplace: vi.fn(async () => {
          throw new Error("IPC failed");
        })
      })
    );
    expect(await store.install("com.example.a")).toEqual({ accepted: false, restartRequired: false, reason: "IPC failed" });
  });

  it("numbers tab requests, so asking for the same tab again is seen", () => {
    const store = new MarketplaceStore(() => bridge());
    store.requestTab("updates");
    const first = store.getSnapshot().tabRequest;
    store.requestTab("updates");
    expect(store.getSnapshot().tabRequest).toEqual({ tab: "updates", seq: (first?.seq ?? 0) + 1 });
  });

  it("gives a tab request once", () => {
    const store = new MarketplaceStore(() => bridge());
    expect(store.takeTabRequest()).toBeUndefined();
    store.requestTab("updates");
    expect(store.takeTabRequest()).toBe("updates");
    expect(store.takeTabRequest()).toBeUndefined();
    expect(store.getSnapshot().tabRequest).toBeUndefined();
  });

  it("stays checking until the last of overlapping checks ends", async () => {
    const finishes: (() => void)[] = [];
    const main = bridge({
      checkMarketplace: vi.fn(
        () => new Promise<ReturnType<typeof marketplaceState>>((resolve) => finishes.push(() => resolve(marketplaceState([updated]))))
      )
    });
    const store = new MarketplaceStore(() => main);
    const first = store.check();
    const second = store.check(true);
    finishes[0]();
    await first;
    expect(store.getSnapshot().checking).toBe(true);
    finishes[1]();
    await second;
    expect(store.getSnapshot().checking).toBe(false);
  });

  it("keeps a plugin installing while a second install of it still runs", async () => {
    const finishes: (() => void)[] = [];
    const main = bridge({
      installFromMarketplace: vi.fn(
        () => new Promise<{ accepted: boolean; restartRequired: boolean }>((resolve) => finishes.push(() => resolve({ accepted: true, restartRequired: true })))
      )
    });
    const store = new MarketplaceStore(() => main);
    const first = store.install("com.example.a");
    const second = store.install("com.example.a");
    finishes[0]();
    await first;
    expect(store.getSnapshot().installingIds).toEqual(["com.example.a"]);
    finishes[1]();
    await second;
    expect(store.getSnapshot().installingIds).toEqual([]);
  });
});

describe("plugin lists", () => {
  const state = marketplaceState([updated, current, notInstalled]);

  it("lists the updates and the plugins not installed", () => {
    expect(pluginsWithUpdates(state).map((p) => p.id)).toEqual(["com.example.a"]);
    expect(pluginsNotInstalled(state).map((p) => p.id)).toEqual(["com.example.c"]);
    expect(pluginsWithUpdates(null)).toEqual([]);
  });

  it("keys a set of updates by plugin and version, in any order", () => {
    const other = plugin("com.example.d", { installedVersion: "1.0.0", update: { version: "1.0.1" } });
    expect(updatesKey([updated, other])).toBe(updatesKey([other, updated]));
    expect(updatesKey([updated])).not.toBe(updatesKey([{ ...updated, update: { version: "1.2.0" } }]));
  });
});
