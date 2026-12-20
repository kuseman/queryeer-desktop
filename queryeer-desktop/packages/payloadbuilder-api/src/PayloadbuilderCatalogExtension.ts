import type { Disposable } from "@queryeer/api/editor/EditorApi.js";
import type { ReactNode } from "react";

export type PayloadbuilderCatalogPanelProps = {
  fileId: string;
  alias: string;
  catalogId: string;
  properties: Record<string, unknown>;
  setProperty: (propertyKey: string, value: unknown) => void;
};

export type PayloadbuilderCatalogContribution = {
  catalogId: string;
  title: string;
  defaultAlias: string;
  allowMultiple: boolean;
  order?: number;
  renderPanel?: (props: PayloadbuilderCatalogPanelProps) => ReactNode;
  filterPersistedProperties?: (properties: Record<string, unknown>) => Record<string, unknown>;
  resolveRuntimeProperties?: (properties: Record<string, unknown>) => Record<string, unknown>;
};

export type PayloadbuilderCatalogRegistry = {
  /**
   * Adds a catalog. One with the id of a built-in catalog (`filesystem`, `http`; until 0.24 also `elasticsearch`,
   * `kafka` and `mongodb`) replaces it until disposed, which brings the built-in back (since 0.21); replace the backend half
   * too. Throws when another plugin already registered that id.
   */
  registerContribution(contribution: PayloadbuilderCatalogContribution): Disposable;
};
