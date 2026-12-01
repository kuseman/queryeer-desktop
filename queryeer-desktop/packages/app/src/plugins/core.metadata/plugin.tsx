import type { Plugin } from "@queryeer/api/plugin/Plugin";
import { MetadataPanel } from "./MetadataPanel";

export const METADATA_PANEL_TAB_ID = "core.metadata.panel.tab";

/** The Metadata panel: every plugin's metadata cache in one place (since 0.26). */
export const coreMetadataPlugin: Plugin = {
  manifest: {
    id: "core.metadata",
    name: "Core Metadata",
    version: "0.1.0",
    kind: "core",
    description: "Bottom panel listing the metadata caches of every plugin, with refresh, clear and pause"
  },
  activate: (context) => {
    context.layout.registerPanel({
      id: "core.metadata.panel",
      tabs: [
        {
          id: METADATA_PANEL_TAB_ID,
          title: "Metadata",
          order: 30,
          render: () => <MetadataPanel />
        }
      ],
      defaultHeight: 220,
      minHeight: 120,
      maxHeight: 420
    });
  }
};
