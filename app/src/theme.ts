import { colorScheme } from "nsh";

export interface Palette {
  bg: string;
  groupedBg: string;
  card: string;
  text: string;
  hint: string;
  separator: string;
  accent: string;
  accentText: string;
  destructive: string;
  destructiveSoft: string;
  good: string;
  chatWall: string;
  bubble: string;
  pill: string;
  glass: string;
  glassRim: string;
  /** The active tab's soft capsule highlight inside the floating TabBar. */
  tabActive: string;
  /** Unread red dot / badge on the tab bar. */
  badge: string;
  /** The in-app banner: glass that reads over any page. */
  banner: string;
  /** The selected segment of a segmented control. */
  segment: string;
  /** The track behind a segmented control. */
  segmentTrack: string;
  /** Hairline around swatches and avatars that could vanish into the background. */
  hairline: string;
}

const light: Palette = {
  bg: "#ffffff",
  groupedBg: "#f2f2f7",
  card: "#ffffff",
  text: "#000000",
  hint: "#6d6d72",
  separator: "#d1d1d6",
  accent: "#0a6ed1",
  accentText: "#ffffff",
  destructive: "#c42b2b",
  destructiveSoft: "rgba(196,43,43,0.12)",
  good: "#1a9e6e",
  chatWall: "#d7e4c6",
  bubble: "#ffffff",
  pill: "#f2f2f7",
  glass: "rgba(255,255,255,0.68)",
  glassRim: "rgba(255,255,255,0.92)",
  tabActive: "rgba(10,110,209,0.11)",
  badge: "#e5484d",
  banner: "rgba(255,255,255,0.78)",
  segment: "#ffffff",
  segmentTrack: "#e3e3e8",
  hairline: "rgba(0,0,0,0.08)",
};

const dark: Palette = {
  bg: "#000000",
  groupedBg: "#000000",
  card: "#1c1c1e",
  text: "#ffffff",
  hint: "#98989f",
  separator: "#38383a",
  accent: "#3a95f0",
  accentText: "#ffffff",
  destructive: "#ff6961",
  destructiveSoft: "rgba(255,105,97,0.18)",
  good: "#30c48d",
  chatWall: "#0f1a12",
  bubble: "#1c1c1e",
  pill: "#2c2c2e",
  glass: "rgba(38,38,40,0.72)",
  glassRim: "rgba(255,255,255,0.16)",
  tabActive: "rgba(58,149,240,0.20)",
  badge: "#ff453a",
  banner: "rgba(44,44,46,0.82)",
  segment: "#636366",
  segmentTrack: "#2c2c2e",
  hairline: "rgba(255,255,255,0.16)",
};

/** The palette for the current appearance (reactive). */
export function palette(): Palette {
  return colorScheme() === "dark" ? dark : light;
}

/** Telegram widget theme variables (`--tg-theme-*`) mapped to the palette. */
export function widgetVars(p: Palette): Record<string, string> {
  return {
    "--tg-theme-bg-color": p.bubble,
    "--tg-theme-secondary-bg-color": p.groupedBg,
    "--tg-theme-text-color": p.text,
    "--tg-theme-hint-color": p.hint,
    "--tg-theme-subtitle-text-color": p.hint,
    "--tg-theme-link-color": p.accent,
    "--tg-theme-accent-text-color": p.accent,
    "--tg-theme-button-color": p.accent,
    "--tg-theme-button-text-color": p.accentText,
    "--tg-theme-destructive-text-color": p.destructive,
    "--tg-theme-section-separator-color": p.separator,
    "--tg-color-scheme": p === dark ? "dark" : "light",
  };
}
