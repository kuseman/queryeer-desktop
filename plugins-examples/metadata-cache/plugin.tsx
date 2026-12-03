import type { Plugin } from "@queryeer/api/plugin/Plugin";
import { MetadataExamplePanel, injectMetadataExampleStyles } from "./MetadataExamplePanel.js";

export const metadataCacheExamplePlugin: Plugin = {
  manifest: {
    id: "example.metadata-cache",
    name: "Fake Metadata Cache",
    version: "0.1.0",
    kind: "feature",
    description: "Browses and searches the fake metadata cache its backend fills"
  },
  activate: (context) => {
    injectMetadataExampleStyles();

    context.layout.registerView({
      id: "example.metadata-cache.panel",
      title: "Fake Metadata",
      defaultZone: "secondarySidebar",
      order: 100,
      render: () => <MetadataExamplePanel context={context} />
    });
  }
};
