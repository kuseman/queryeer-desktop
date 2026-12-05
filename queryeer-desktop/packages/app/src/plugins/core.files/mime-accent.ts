import type { TabHeaderStyle } from "@queryeer/api/extensions/LayoutExtension";
import { getCoreSettingsService } from "../core.settings/service";

export const MIME_TYPES_SETTING_ID = "core.files.mimeTypes";

/**
 * The tab colour the user gave a MIME type (Settings → Files), or null when it has none. Also for a tab that stands
 * for another type, e.g. a plugin's dashboard taking the colour of the plugin's query files.
 */
export function mimeTypeAccent(mimeType: string): TabHeaderStyle | null {
  const configured = getCoreSettingsService()?.getValue(MIME_TYPES_SETTING_ID);
  if (!Array.isArray(configured)) {
    return null;
  }
  const item = configured.find(
    (entry: unknown) => entry !== null && typeof entry === "object" && (entry as Record<string, unknown>).mimeType === mimeType
  ) as { color?: unknown } | undefined;
  if (typeof item?.color !== "string" || item.color.length === 0) {
    return null;
  }
  return {
    className: "tab-accent",
    style: { "--tab-accent-color": item.color } as React.CSSProperties
  };
}
