import type {
  LayoutActionIconRenderer,
  TabHeaderStyle,
  TabHeaderStyleContext,
  TabHeaderStyleContribution
} from "@queryeer/api/extensions/LayoutExtension";

/** The tab header styles of every contribution, combined. */
export type ComposedTabHeaderStyle = {
  className: string;
  indicatorClassName: string;
  style?: React.CSSProperties;
  statusIcon?: LayoutActionIconRenderer;
  statusIconTitle?: string;
  icon?: LayoutActionIconRenderer;
  accentColor?: string;
};

/** The class and CSS variable that draw the accent bar on a tab and on an explorer row. Host names, not plugin API. */
export const TAB_ACCENT_CLASS = "tab-accent";
export const TAB_ACCENT_COLOR_VARIABLE = "--tab-accent-color";

/** The contributions in the order they are combined in: by `order`, lowest first. */
export function orderTabHeaderStyles(contributions: readonly TabHeaderStyleContribution[]): TabHeaderStyleContribution[] {
  return [...contributions].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** The accent a style sets: `accentColor`, or the inline `--tab-accent-color` styles set before 0.28. */
function accentOf(style: TabHeaderStyle): string | undefined {
  if (typeof style.accentColor === "string" && style.accentColor.length > 0) {
    return style.accentColor;
  }
  const legacy = (style.style as Record<string, unknown> | undefined)?.[TAB_ACCENT_COLOR_VARIABLE];
  return typeof legacy === "string" && legacy.length > 0 ? legacy : undefined;
}

// Each failing contribution is logged once, not on every render
const reportedFailures = new Set<string>();

function renderSafely(contribution: TabHeaderStyleContribution, context: TabHeaderStyleContext): TabHeaderStyle | null {
  try {
    return contribution.render(context);
  } catch (error) {
    if (!reportedFailures.has(contribution.id)) {
      reportedFailures.add(contribution.id);
      console.warn(`[layout] tab header style ${contribution.id} failed`, error);
    }
    return null;
  }
}

/**
 * Combines the styles of contributions already in order (`orderTabHeaderStyles`): class names add up, and for style
 * properties, the status icon, the icon and the accent colour a later contribution wins. A contribution that throws is
 * skipped, so it costs the tab only its own style.
 */
export function composeTabHeaderStyle(
  ordered: readonly TabHeaderStyleContribution[],
  context: TabHeaderStyleContext
): ComposedTabHeaderStyle {
  return ordered
    .map((contribution) => renderSafely(contribution, context))
    .filter((style): style is TabHeaderStyle => style !== null && style !== undefined)
    .reduce<ComposedTabHeaderStyle>(
      (acc, style) => ({
        className: [acc.className, style.className].filter(Boolean).join(" "),
        indicatorClassName: [acc.indicatorClassName, style.indicatorClassName].filter(Boolean).join(" "),
        style: { ...acc.style, ...style.style },
        statusIcon: style.statusIcon ?? acc.statusIcon,
        statusIconTitle: style.statusIconTitle ?? acc.statusIconTitle,
        icon: style.icon ?? acc.icon,
        accentColor: accentOf(style) ?? acc.accentColor
      }),
      { className: "", indicatorClassName: "" }
    );
}

/** The class names and inline style for a tab: the accent colour, if any, drawn by the `tab-accent` class. */
export function tabElementStyle(composed: ComposedTabHeaderStyle): { className: string; style?: React.CSSProperties } {
  if (!composed.accentColor) {
    return { className: composed.className, style: composed.style };
  }
  const classNames = new Set(composed.className.split(" ").filter(Boolean));
  classNames.add(TAB_ACCENT_CLASS);
  return {
    className: [...classNames].join(" "),
    style: { ...composed.style, [TAB_ACCENT_COLOR_VARIABLE]: composed.accentColor } as React.CSSProperties
  };
}
