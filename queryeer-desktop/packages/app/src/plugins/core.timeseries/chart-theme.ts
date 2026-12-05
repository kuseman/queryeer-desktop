/** For themes without the `--chart-series-*` variables (custom themes from before 0.26), by the theme's mode. */
const FALLBACK = {
  dark: ["#4e9fe0", "#e8a33d", "#3fb68b", "#d9625e", "#a98ae0", "#4cc3c7", "#d6c54a", "#c97bb8"],
  light: ["#1f6fbf", "#c0700f", "#0f8a5f", "#c0392b", "#7b5cc4", "#138a8f", "#8a7a00", "#a8478f"]
};

export type ChartTheme = {
  /** Eight series colours; series beyond eight reuse them. */
  series: string[];
  axis: string;
  grid: string;
  warning: string;
  critical: string;
};

/** The chart colours of the current theme, read from its CSS variables. */
export function readChartTheme(root: HTMLElement = document.documentElement): ChartTheme {
  const style = getComputedStyle(root);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const mode = style.getPropertyValue("color-scheme").trim() === "light" ? "light" : "dark";
  return {
    series: FALLBACK[mode].map((fallback, i) => read(`--chart-series-${i + 1}`, fallback)),
    axis: read("--text-1", mode === "light" ? "#4b5563" : "#858585"),
    grid: read("--border", mode === "light" ? "#d0d7de" : "#454545"),
    warning: read("--state-warning", "#f59e0b"),
    critical: read("--state-error", "#ef4444")
  };
}

export const seriesColor = (theme: ChartTheme, index: number): string => theme.series[index % theme.series.length];

/** `color` at `alpha`, for a stacked chart's fill; hex colours only, others are returned as they are. */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (!hex) {
    return color;
  }
  const value = parseInt(hex[1], 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}
