import type { MarketplacePlugin, MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";

export function plugin(id: string, extra: Partial<MarketplacePlugin> = {}): MarketplacePlugin {
  return { id, name: id, categories: [], ...extra };
}

export function marketplaceState(plugins: MarketplacePlugin[], extra: Partial<MarketplaceState> = {}): MarketplaceState {
  return {
    catalogUrl: "https://plugins.example.test/list.json",
    catalog: { fetchedAt: "2026-12-01T10:00:00Z", generatedAt: "2026-11-30T12:00:00Z", keyId: "catalog-test-1", plugins },
    ...extra
  };
}
