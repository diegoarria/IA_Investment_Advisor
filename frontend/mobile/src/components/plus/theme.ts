// Nuvos Plus — Strategy Lab y Portfolio X-Ray usan el tema estándar de la
// app (useTheme/ThemeContext), no una paleta propia (Diego, 2026-12-31:
// revirtió la identidad "Institutional Intelligence" por consistencia
// visual con el resto de la plataforma). Este archivo solo conserva las
// paletas de datos que son deliberadamente independientes del tema
// claro/oscuro — identidad categórica por activo y la rampa secuencial de
// magnitud de correlación — igual que cualquier chart cuyas series no
// deban repintarse al cambiar de tema.
//
// Ambas paletas revalidadas con el script de la skill dataviz
// (scripts/validate_palette.js --surface "#03060e" --mode dark, el fondo
// oscuro real de la app) tras el cambio de fondo: todos los checks siguen
// pasando (banda de luminosidad, piso de croma, separación CVD, piso de
// visión normal, contraste). No reusar --accent (verde) como color
// secuencial de correlación: la correlación es una magnitud, no una señal
// de marca o de polaridad (sube/baja), así que usa un solo hue azul en vez
// del verde de marca (regla dataviz: "sequential = one hue", distinto del
// accent).

/** Identidad por activo en gráficos multi-activo (líneas de precio,
 * small-multiples). Orden fijo — nunca se reasigna por ranking/filtro
 * (regla dataviz). Los primeros 3 slots son los únicos que pasan el check
 * "all-pairs" para comparaciones simultáneas; más de 3 activos visibles a
 * la vez deben plegarse a un color "Otros" (gris neutro) en vez de tomar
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

const OTHER_ASSET_COLOR = "#5c6883";

export function assetColor(index: number): string {
  if (index < ASSET_PALETTE.length) return ASSET_PALETTE[index];
  return OTHER_ASSET_COLOR;
}

/** Rampa secuencial de un solo hue (azul) para magnitud de correlación
 * (0 → 1), claro→oscuro. Ordinal, validada con --ordinal contra el fondo
 * real #03060e. */
export const CORRELATION_RAMP = ["#cce3fd", "#9dc8f7", "#519ced", "#2370cd", "#1757ac"] as const;

/** Color de magnitud de correlación: valores negativos usan el rojo
 * estándar de la app (son polaridad, no magnitud) — solo |valor| mapea a
 * la rampa secuencial. `downColor`/`mutedColor` vienen del tema activo
 * (useTheme()), para no fijar un color de polaridad distinto del resto
 * de la plataforma. */
export function correlationColor(value: number | null, downColor: string, mutedColor: string): string {
  if (value === null) return mutedColor;
  if (value < 0) return downColor;
  const clamped = Math.max(0, Math.min(1, value));
  const idx = Math.min(CORRELATION_RAMP.length - 1, Math.floor(clamped * CORRELATION_RAMP.length));
  return CORRELATION_RAMP[idx];
}
