// Nuvos Radar Mobile — "Institutional Luxury" design system. Nació como
// prototipo aislado (2026-12-30) y desde entonces se promovió a
// producción, fase por fase (Resumen y las otras 6 fases de la ficha,
// luego el landing/catálogo) — ver NUVOS_RADAR_INSTITUTIONAL_LUXURY_
// DESIGN.md (Entregable 3) para la justificación de cada decisión.
//
// Hereda la identidad ya aprobada (verde dominante #16A34A, fondo
// estándar de la app en dark/light desde 2026-12-30) y la refina:
// más tonos de "elevación" entre tarjetas, un segundo verde más oscuro
// para profundidad, tipografía con roles explícitos (nunca fontWeight
// numérico sobre una sola fuente cargada — ver nota en el doc), y una
// escala de espaciado/radio consistente de 8pt.
import { dark as appDark, light as appLight } from "../../../lib/ThemeContext";

export interface LuxColors {
  bg: string;
  surface1: string; // tarjeta base
  surface2: string; // tarjeta elevada (hero, score)
  surface3: string; // elemento dentro de una tarjeta (chip, fila)
  border: string;
  borderStrong: string;
  text: string;
  textSub: string;
  textMuted: string;
  textDim: string;
  accent: string;
  accentDeep: string;
  accentSoft: string; // fondo tintado del acento (badges, barras)
  up: string;
  down: string;
  warning: string;
  gold: string; // acento de lujo — SOLO para el número hero de Score/Valuación, nunca decorativo
}

export const LUX_DARK: LuxColors = {
  bg: appDark.bg, // #03060e — estándar de la app
  surface1: "#0A1510",
  surface2: "#0E1E16",
  surface3: "#132A1E",
  border: "rgba(22,163,74,0.14)",
  borderStrong: "rgba(22,163,74,0.30)",
  text: "#F3F7F4",
  textSub: "#9CB3A3",
  textMuted: "#5E7868",
  textDim: "#3A4A40",
  accent: "#16A34A",
  accentDeep: "#0F7A37",
  accentSoft: "rgba(22,163,74,0.14)",
  up: "#4ADE80",
  down: "#F87171",
  warning: "#F59E0B",
  gold: "#D4A24C",
};

export const LUX_LIGHT: LuxColors = {
  bg: appLight.bg, // #f4f7fb — estándar de la app
  surface1: "#FFFFFF",
  surface2: "#EEF6F0",
  surface3: "#E3F0E6",
  border: "rgba(22,163,74,0.16)",
  borderStrong: "rgba(22,163,74,0.30)",
  text: "#071A0F",
  textSub: "#355645",
  textMuted: "#5B7A68",
  textDim: "#9BB8A7",
  accent: "#16A34A",
  accentDeep: "#0F7A37",
  accentSoft: "rgba(22,163,74,0.10)",
  up: "#15803D",
  down: "#DC2626",
  warning: "#B45309",
  gold: "#A47522",
};

export function luxColorsFor(isDark: boolean): LuxColors {
  return isDark ? LUX_DARK : LUX_LIGHT;
}

// Tipografía — roles explícitos, cada uno con su propio archivo de
// fuente ya cargado (DMSans_400/500/600/700/800 en app/_layout.tsx).
// Nunca fontWeight numérico sobre fontFamily "DMSans_400Regular" (el
// bug de glifos "entrecortados" que ya diagnosticamos en RadarJourneyNav
// esta misma sesión) — cada rol fija su PROPIA fontFamily real.
export const LUX_FONT = {
  display: "DMSans_800ExtraBold", // precio/% hero
  headline: "DMSans_700Bold", // título de sección
  title: "DMSans_700Bold", // título de tarjeta
  body: "DMSans_500Medium",
  bodyRegular: "DMSans_400Regular",
  caption: "DMSans_600SemiBold", // etiquetas uppercase, badges
};

export const LUX_TYPE = {
  display: 36, // número hero (precio vs. valor, score)
  metric: 24, // cifra secundaria destacada
  headline: 20, // título de pantalla
  title: 16, // título de tarjeta/sección
  body: 14, // texto principal — piso real de legibilidad
  caption: 12, // texto secundario
  micro: 10.5, // SOLO etiquetas uppercase/metadatos
};

export const LUX_SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 };
export const LUX_RADIUS = { sm: 10, md: 16, lg: 22, pill: 999 };

export function luxRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
