// Nuvos Plus — "Institutional Intelligence" visual identity (Strategy Lab +
// Portfolio X-Ray only). A fixed premium-dark sub-brand, independent of the
// app's own light/dark theme toggle — same architectural pattern as
// `useViTheme` in src/app/subvaluadas/page.tsx (local CSS-var override on a
// wrapping element, never a global theme change). Diego, 2026-12-31: keep
// this palette always-dark regardless of the user's app-wide theme setting.

import { useMemo } from "react";

export function usePlusTheme(): React.CSSProperties {
  return useMemo(
    () => ({
      ["--bg" as string]: "#020c06",
      ["--card" as string]: "#071a0e",
      ["--card-2" as string]: "#0b2213",
      ["--raised" as string]: "#071a0e",
      ["--border" as string]: "#16321f",
      ["--border-s" as string]: "#1f4229",
      ["--text" as string]: "#eaf5ee",
      ["--sub" as string]: "#8fb39b",
      ["--muted" as string]: "#4f7360",
      ["--dim" as string]: "#4f7360",
      ["--accent" as string]: "#16a34a",
      ["--accent-l" as string]: "#22c55e",
      ["--accent-d" as string]: "#0f7a37",
      ["--up" as string]: "#22c55e",
      ["--down" as string]: "#f43f5e",
      background: "var(--bg)",
    }),
    []
  );
}

export const PLUS_ACCENT = "#16a34a";
export const PLUS_ACCENT_L = "#22c55e";
export const PLUS_DOWN = "#f43f5e";

// dataviz-validated categorical set (ran scripts/validate_palette.js --mode
// dark --surface #020c06 — ALL CHECKS PASS, see commit notes). Fixed order,
// never cycled/reassigned when the series count changes.
export const PLUS_CATEGORICAL = [
  "#338ced", // blue
  "#e76624", // orange
  "#00a888", // aqua
  "#d28e05", // yellow
  "#e24d8b", // magenta
  "#0aac23", // green
  "#9887ef", // violet
  "#eb6263", // red
];

// Sequential single-hue green ramp for the correlation heatmap (magnitude
// encoding). Lightness increases monotonically step-to-step, per dataviz's
// sequential-ramp rule (validator script only covers categorical sets; this
// is a manual lightness check — confirmed increasing from surface to peak).
export const PLUS_SEQUENTIAL_GREEN = [
  "#0b2213",
  "#123a1f",
  "#1a522a",
  "#238a39",
  "#16a34a",
  "#22c55e",
  "#4ade80",
];
