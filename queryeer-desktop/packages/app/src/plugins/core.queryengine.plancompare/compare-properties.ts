import type { GraphPropertyValue, GraphVertex } from "@queryeer/api/graph";
import { changeOf, type Change } from "./plan-diff";

export type PropertyRow = {
  key: string;
  group: string;
  label: string;
  a?: GraphPropertyValue;
  b?: GraphPropertyValue;
  unit?: string;
  /** The change from a to b for numbers on both sides. */
  change?: Change;
  changed: boolean;
};

/** Every property of both vertices, by group then property, A's order first. */
export function pairPropertyRows(a: GraphVertex | undefined, b: GraphVertex | undefined): PropertyRow[] {
  const rows = new Map<string, PropertyRow>();
  const add = (vertex: GraphVertex | undefined, side: "a" | "b") => {
    for (const group of vertex?.properties ?? []) {
      for (const property of group.properties) {
        const key = `${group.id}\u0000${property.id}`;
        const row = rows.get(key) ?? { key, group: group.label, label: property.label, changed: false };
        row[side] = property.value;
        if (property.unit !== undefined) {
          row.unit ??= property.unit;
        }
        rows.set(key, row);
      }
    }
  };
  add(a, "a");
  add(b, "b");
  for (const row of rows.values()) {
    row.changed = (row.a ?? null) !== (row.b ?? null);
    const change = typeof row.a === "number" && typeof row.b === "number" ? changeOf(row.a, row.b) : undefined;
    if (change) {
      row.change = change;
    }
  }
  return [...rows.values()];
}
