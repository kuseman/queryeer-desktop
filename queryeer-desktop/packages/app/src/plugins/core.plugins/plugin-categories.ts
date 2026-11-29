import { PLUGIN_CATEGORIES, type PluginCategory } from "@queryeer/api/plugin/PluginInventory";

/** A plugin's group: its primary category, or "other" when it declares none Queryeer knows. */
export type PluginGroup = PluginCategory | "other";

const LABELS: Record<PluginGroup, { one: string; many: string }> = {
  queryengine: { one: "Query engine", many: "Query engines" },
  "jdbc-dialect": { one: "JDBC dialect", many: "JDBC dialects" },
  "payloadbuilder-catalog": { one: "Payloadbuilder catalog", many: "Payloadbuilder catalogs" },
  output: { one: "Output", many: "Outputs" },
  editor: { one: "Editor", many: "Editors" },
  tool: { one: "Tool", many: "Tools" },
  theme: { one: "Theme", many: "Themes" },
  other: { one: "Other", many: "Other" }
};

export function categoryLabel(group: PluginGroup): string {
  return LABELS[group].one;
}

export function groupLabel(group: PluginGroup): string {
  return LABELS[group].many;
}

export function primaryGroup(categories: readonly PluginCategory[] | undefined): PluginGroup {
  return categories?.[0] ?? "other";
}

/** The items grouped by primary category, in the schema's order of categories with Other last, each group by name. */
export function groupByCategory<T extends { name: string; categories?: readonly PluginCategory[] }>(items: readonly T[]): [PluginGroup, T[]][] {
  const order: PluginGroup[] = [...PLUGIN_CATEGORIES, "other"];
  const groups = new Map<PluginGroup, T[]>();
  for (const item of items) {
    const group = primaryGroup(item.categories);
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return order
    .filter((group) => groups.has(group))
    .map((group) => [group, [...(groups.get(group) ?? [])].sort((a, b) => a.name.localeCompare(b.name))]);
}
