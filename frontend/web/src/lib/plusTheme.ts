// Nuvos Plus (Strategy Lab + Portfolio X-Ray). Diego, 2026-12-31: the
// earlier "Institutional Intelligence" sub-brand (a fixed premium-dark
// palette distinct from the rest of the app) broke visual consistency with
// the platform — reverted. These two pages now inherit the app's real
// `:root`/`[data-theme="light"]` tokens from globals.css like every other
// page; `usePlusTheme()` is kept as a no-op so call sites don't need to
// change.

import { useMemo } from "react";

export function usePlusTheme(): React.CSSProperties {
  return useMemo(() => ({}), []);
}

export const PLUS_ACCENT = "#00b96d"; // platform's real --accent
export const PLUS_ACCENT_L = "#00e887"; // platform's real --accent-l
export const PLUS_DOWN = "#f43f5e";

// dataviz-validated categorical set (ran scripts/validate_palette.js --mode
// dark --surface #03060e, the platform's real --bg — ALL CHECKS PASS).
// Fixed order, never cycled/reassigned when the series count changes.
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
// encoding), built from the platform's real bg (#03060e) up to its real
// --accent-l (#00e887). Lightness increases monotonically step-to-step, per
// dataviz's sequential-ramp rule (validator script only covers categorical
// sets; this is a manual lightness check — confirmed increasing from
// surface to peak).
export const PLUS_SEQUENTIAL_GREEN = [
  "#0a1a12",
  "#0d2e1e",
  "#0f4729",
  "#0a6b3a",
  "#00914f",
  "#00b96d",
  "#00e887",
];

// Sequential single-hue RED ramp (2027-01-01, refinamiento de Portfolio
// X-Ray: la matriz de correlación usaba SOLO el ramp verde para todo el
// rango -1..+1, lo que hacía indistinguibles "muy negativo" y "poco
// positivo" — mismo problema que dataviz documenta como anti-patrón
// "sequential hue para datos de polaridad". Mismos pasos de luminosidad
// que PLUS_SEQUENTIAL_GREEN (de casi-fondo a `--down` real #f43f5e), para
// que ambas mitades de la escala diverging tengan el mismo "peso" visual.
export const PLUS_SEQUENTIAL_RED = [
  "#1a0a0c",
  "#330f14",
  "#4d1118",
  "#7a1420",
  "#a01729",
  "#c81f35",
  "#f43f5e",
];
