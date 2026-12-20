import type { Plugin } from "@queryeer/api/plugin/Plugin";
import {
  PAYLOADBUILDER_SERVICE,
  type PayloadbuilderCatalogContribution,
  type PayloadbuilderCatalogPanelProps
} from "@queryeer/payloadbuilder-api";
import { WeatherCatalogPanel, injectWeatherCatalogStyles } from "./WeatherCatalogPanel.js";

const weatherCatalogContribution: PayloadbuilderCatalogContribution = {
  catalogId: "example.fake",
  title: "Fake Catalog",
  defaultAlias: "fake",
  allowMultiple: false,
  order: 50,
  renderPanel: (props: PayloadbuilderCatalogPanelProps) => (
    <WeatherCatalogPanel {...props} />
  ),
  filterPersistedProperties: (properties) => {
    return properties as Record<string, unknown>;
  },
  resolveRuntimeProperties: (properties) => {
    return { ...properties as Record<string, unknown>, _resolvedAt: new Date().toISOString() };
  }
};

export const weatherCatalogPlugin: Plugin = {
  manifest: {
    id: "example.payloadbuilder-catalog",
    name: "Fake Payloadbuilder Catalog",
    version: "0.1.0",
    kind: "feature",
    description: "A Payloadbuilder catalog example contributing a fake table and table-valued function",
    dependencies: ["queryengine.payloadbuilder"],
    requiredCapabilities: ["query.engine.payloadbuilder"]
  },
  activate: (context) => {
    injectWeatherCatalogStyles();

    // The payloadbuilder engine's catalog registry, through its service (a dependency on queryengine.payloadbuilder)
    context.services.require(PAYLOADBUILDER_SERVICE).catalogs.registerContribution(weatherCatalogContribution);
  }
};
