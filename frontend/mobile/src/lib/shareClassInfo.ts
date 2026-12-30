// Nuvos Radar Mobile — Fase 3 (parity audit, 2026-12-09): identical
// content to Web's SHARE_CLASS_INFO (frontend/web/src/components/
// subvaluadas/radarUi.tsx) — the only two tickers in the published
// catalog with a real, documented dual-class explanation today. This
// is static explanatory copy, not derived from any dynamic catalog
// data (so it does NOT duplicate Fase 1's endpoint or Fase 2's
// resolver) — ported verbatim rather than re-written, since it's the
// same real, already-reviewed text shown to Web users.
export interface ShareClassInfo {
  label: string;
  body: string;
}

export const SHARE_CLASS_INFO: Record<string, ShareClassInfo> = {
  GOOGL: {
    label: "Alphabet Clase A — GOOGL",
    body:
      "Acción Clase A de Alphabet Inc., con un voto por acción en decisiones corporativas. " +
      "Sus derechos económicos (participación en utilidades, dividendos si los hubiera) son los " +
      "mismos que los de la Clase C (GOOG), salvo por el voto. La cotización de GOOGL puede " +
      "diferir de la de GOOG — son instrumentos distintos del mismo emisor, no sustitutos entre sí.",
  },
  GOOG: {
    label: "Alphabet Clase C — GOOG",
    body:
      "Acción Clase C de Alphabet Inc., sin derecho de voto ordinario en decisiones corporativas " +
      "(salvo que la ley lo exija en casos específicos). Sus derechos económicos (participación en " +
      "utilidades, dividendos si los hubiera) son los mismos que los de la Clase A (GOOGL), salvo " +
      "por el voto. La cotización de GOOG puede diferir de la de GOOGL — son instrumentos " +
      "distintos del mismo emisor, no sustitutos entre sí.",
  },
};

/** Returns the share-class explanation for a ticker, or null when none
 * exists — never fabricates one for a ticker without a real, reviewed
 * explanation on file. */
export function shareClassInfoFor(ticker: string): ShareClassInfo | null {
  return SHARE_CLASS_INFO[ticker.toUpperCase()] ?? null;
}
