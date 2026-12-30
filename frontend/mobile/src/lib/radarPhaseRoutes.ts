// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): the 8 real
// phase slugs (Resumen + 7 fases), matching Web's production route
// names exactly (frontend/web/src/app/subvaluadas/radar/[ticker]/*) —
// never the dev-only /resumen-preview/ tree, and never the orphaned
// ValuacionPreview.tsx/RiesgosPreview.tsx component names. Pure path-
// building, zero React Native imports — stays unit-testable.
export const RADAR_PHASES = [
  "resumen",
  "entender-negocio",
  "entender-industria",
  "riesgos-a-vigilar",
  "conocer-liderazgo",
  "construir-tesis",
  "entender-finanzas",
  "entender-valuacion",
] as const;

export type RadarPhase = (typeof RADAR_PHASES)[number];

export const RADAR_PHASE_LABELS: Record<RadarPhase, string> = {
  resumen: "Resumen",
  "entender-negocio": "Modelo de negocio",
  "entender-industria": "Industria",
  "riesgos-a-vigilar": "Riesgos",
  "conocer-liderazgo": "Liderazgo",
  "construir-tesis": "Tesis de inversión",
  "entender-finanzas": "Finanzas",
  "entender-valuacion": "Valuación",
};

// Parity fix (2026-12-29): the 6 phases whose content is fundamentally
// editorial narrative (not valuation numbers) — mirrors Web's
// RadarEditorialOnlyFallback.tsx doc comment exactly. entender-finanzas
// and entender-valuacion are deliberately excluded: they genuinely need
// the financial-diagnostic data and must never fall back to editorial-
// only content.
export const RADAR_EDITORIAL_PHASES: ReadonlySet<RadarPhase> = new Set([
  "resumen",
  "entender-negocio",
  "entender-industria",
  "riesgos-a-vigilar",
  "conocer-liderazgo",
  "construir-tesis",
]);

export function isRadarEditorialPhase(phase: RadarPhase): boolean {
  return RADAR_EDITORIAL_PHASES.has(phase);
}

/** Builds the Expo Router path for one phase of one ticker. "resumen"
 * is the index route (app/subvaluadas/radar/[ticker]/index.tsx); every
 * other phase is its own nested segment, same ticker identity carried
 * through the URL itself (never only in component state) so deep-
 * linking/back-navigation never loses it. */
export function radarPhasePath(ticker: string, phase: RadarPhase): string {
  const base = `/subvaluadas/radar/${ticker}`;
  return phase === "resumen" ? base : `${base}/${phase}`;
}

/** All 8 real routes for one ticker, in phase order. */
export function radarPhaseRoutes(ticker: string): string[] {
  return RADAR_PHASES.map((phase) => radarPhasePath(ticker, phase));
}
