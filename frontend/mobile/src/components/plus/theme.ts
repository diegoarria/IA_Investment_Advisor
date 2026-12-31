// Nuvos Plus — "Institutional Intelligence": paleta fija para Strategy Lab
// y Portfolio X-Ray (Fase 3/4, 2026-12-31). Deliberadamente INDEPENDIENTE
// del tema claro/oscuro de la app (useTheme/ThemeContext) — Diego pidió una
// identidad visual premium propia para esta sección, siempre oscura.
//
// Paletas categórica y secuencial validadas contra este fondo con el
// script de la skill dataviz (scripts/validate_palette.js --surface
// "#020c06" --mode dark): ambas pasan todos los checks (banda de
// luminosidad, piso de croma, separación CVD, piso de visión normal,
// contraste). No reusar --accent (verde) como color secuencial de
// correlación: la correlación es una magnitud, no una señal de marca o de
// polaridad (sube/baja), así que usa un solo hue azul en vez del verde de
// marca (regla dataviz: "sequential = one hue", distinto del accent).

export const PLUS = {
  bg: "#020c06",
  card: "#071a0e",
  card2: "#0b2213",
  border: "#16321f",
  borderStrong: "#1f4229",
  text: "#eaf5ee",
  sub: "#8fb39b",
  muted: "#4f7360",
  accent: "#16a34a",
  accentLight: "#22c55e",
  accentDark: "#0f7a37",
  up: "#22c55e",
  down: "#f43f5e",
} as const;

/** Mismo objeto que `dark`/`light` de ThemeContext.tsx (shape `Colors`),
 * con los valores Institutional Intelligence — permite pasar esta paleta
 * a componentes compartidos (GlowCard, StatCard, etc.) que ya reciben
 * `colors: Colors` por prop, sin tocar su lógica ni duplicarla. */
export const PLUS_COLORS = {
  bg: PLUS.bg,
  bgRaised: "#04140a",
  card: PLUS.card,
  cardElevated: PLUS.card2,
  border: PLUS.border,
  borderStrong: PLUS.borderStrong,
  text: PLUS.text,
  textSub: PLUS.sub,
  textMuted: PLUS.muted,
  textDim: "#3a5b49",
  placeholder: "#3a5b49",
  accent: PLUS.accent,
  accentLight: PLUS.accentLight,
  accentDark: PLUS.accentDark,
  accentGlow: `${PLUS.accent}2e`,
  accentPulse: `${PLUS.accentLight}14`,
  up: PLUS.up,
  down: PLUS.down,
  warning: "#f59e0b",
  info: "#3b82f6",
} as const;

/** Identidad por activo en gráficos multi-activo (líneas de precio,
 * small-multiples). Orden fijo — nunca se reasigna por ranking/filtro
 * (regla dataviz). Los primeros 3 slots son los únicos que pasan el check
 * "all-pairs" para comparaciones simultáneas; más de 3 activos visibles a
 * la vez deben plegarse a un color "Otros" (`PLUS.muted`) en vez de tomar
 * un slot 9 inventado. */
export const ASSET_PALETTE = [
  "#338ced", // azul
  "#e76624", // naranja
  "#00a888", // aqua
  "#d28e05", // amarillo
  "#e24d8b", // magenta
  "#0aac23", // verde
  "#9887ef", // violeta
  "#eb6263", // rojo
] as const;

export function assetColor(index: number): string {
  if (index < ASSET_PALETTE.length) return ASSET_PALETTE[index];
  return PLUS.muted;
}

/** Rampa secuencial de un solo hue (azul) para magnitud de correlación
 * (0 → 1), claro→oscuro. Ordinal, validada con --ordinal contra el fondo
 * #020c06 (light-end contrast 2.83:1). */
export const CORRELATION_RAMP = ["#cce3fd", "#9dc8f7", "#519ced", "#2370cd", "#1757ac"] as const;

/** Color de magnitud de correlación: valores negativos usan PLUS.down (son
 * polaridad, no magnitud) — solo |valor| mapea a la rampa secuencial. */
export function correlationColor(value: number | null): string {
  if (value === null) return PLUS.muted;
  if (value < 0) return PLUS.down;
  const clamped = Math.max(0, Math.min(1, value));
  const idx = Math.min(CORRELATION_RAMP.length - 1, Math.floor(clamped * CORRELATION_RAMP.length));
  return CORRELATION_RAMP[idx];
}
