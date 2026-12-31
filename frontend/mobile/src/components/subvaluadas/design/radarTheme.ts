// Nuvos Radar Mobile — rediseño visual profundo (2026-12-15, imagen de
// referencia explícita de Diego): fondo casi negro con tinte verde
// (#020C06) y verde de marca (#16A34A) como acento DOMINANTE — ya no
// dorado. Esto reemplaza deliberadamente la paleta de Fase 12 (que
// replicaba fielmente el dorado decorativo que Web usaba entonces):
// la nueva dirección de diseño pide explícitamente este fondo/verde
// exactos, verificados contra la imagen de referencia pixel por pixel
// (header, tarjetas, barras y gráficas del mock), no una suposición.
//
// El verde ahora cumple doble función — dominante Y de acción —, igual
// que en la imagen de referencia (tarjetas, barras, badges y botones
// comparten la misma familia de verde, diferenciados por intensidad/
// opacidad, no por tono). Los colores semánticos reales (up/down,
// impacto alto/medio/bajo de riesgo) se mantienen como la ÚNICA fuente
// de color no-verde — nunca decorativos, solo cuando el dato real lo
// exige (ver "Evita colores innecesarios" en la instrucción original).
export interface RadarColors {
  bg: string;
  raised: string;
  card: string;
  card2: string;
  border: string;
  borderStrong: string;
  text: string;
  sub: string;
  muted: string;
  dim: string;
  accent: string; // verde de marca — dominante y de acción
  accentLight: string;
  up: string;
  down: string;
}

// Diego, 2026-12-30: el fondo de pantalla de Radar pasa a ser el mismo
// estándar oscuro/claro de toda la app (ThemeContext.tsx `dark.bg`/
// `light.bg`) — el resto de la paleta (tarjetas, acento verde, bordes,
// texto) permanece exactamente como quedó en la decisión del 2026-12-15,
// sin revertirla; solo el `bg` deja de ser el casi-negro-verde propio de
// Radar para alinear la pantalla de fondo con el resto de Nuvos.
export const RADAR_DARK: RadarColors = {
  bg: "#03060e", raised: "#071A0F", card: "#0A2213", card2: "#0D2817",
  border: "rgba(22,163,74,0.16)", borderStrong: "rgba(22,163,74,0.32)",
  text: "#F3F7F4", sub: "#9CB3A3", muted: "#5E7868", dim: "#3A4A40",
  accent: "#16A34A", accentLight: "#4ADE80", up: "#4ADE80", down: "#F87171",
};

export const RADAR_LIGHT: RadarColors = {
  bg: "#f4f7fb", raised: "#E9F3EB", card: "#FFFFFF", card2: "#F3FAF4",
  border: "rgba(22,163,74,0.18)", borderStrong: "rgba(22,163,74,0.32)",
  text: "#071A0F", sub: "#355645", muted: "#5B7A68", dim: "#9BB8A7",
  accent: "#16A34A", accentLight: "#15803D", up: "#15803D", down: "#DC2626",
};

export function radarColorsFor(isDark: boolean): RadarColors {
  return isDark ? RADAR_DARK : RADAR_LIGHT;
}

// Compatibilidad: código previo de Fase 12 importaba RADAR_GOLD como
// "el acento dominante de Radar" — ahora apunta al verde real de la
// nueva dirección de diseño, para que cualquier referencia restante
// (badges, subrayados puntuales) seguida use el acento correcto sin
// tener que tocar cada archivo en el mismo cambio.
export const RADAR_GOLD = "#16A34A";
export const RADAR_GOLD_LIGHT = "#4ADE80";

// Escala tipográfica — portada del comentario de Web
// ("--fs-body-sm: 14px; texto secundario — nunca menor a esto por
// defecto"). Mobile usaba tamaños de hasta 10-10.5px en varias
// tarjetas; esta escala fija un piso real de legibilidad.
export const RADAR_TYPE = {
  display: 28, // precio/cifra protagonista
  metric: 22, // cifra secundaria destacada
  h1: 20, // título de pantalla (nombre de la empresa)
  h2: 17, // título de sección/tarjeta
  body: 15, // texto principal
  bodySm: 13.5, // texto secundario — piso real, nunca menor
  label: 11, // SOLO etiquetas uppercase/metadatos, nunca prosa
};

export const RADAR_RADIUS = { card: 22, chip: 14, pill: 999 };
export const RADAR_SPACE = { xs: 6, sm: 10, md: 14, lg: 18, xl: 24 };

/** Convierte un hex de 6 dígitos a rgba con el alpha dado — usado para
 * los tintes de `RadarCard`/`RadarIconSquare` (mismo mecanismo que
 * Web's `${tint}1f`/`${tint}66`, expresado como rgba real para
 * react-native/expo-linear-gradient). */
export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
