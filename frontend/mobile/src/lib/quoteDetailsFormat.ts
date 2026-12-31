// Paridad Web (lib/types/stock.ts's fmtVolume/fmtMarketCap/fmtEarningsDate):
// mismo contrato que backend/app/api/routes/market.py's _parse_quote_light
// (GET /api/market/quote-details) — un snapshot cacheado (TTL en backend),
// nunca un precio en vivo por WebSocket, que es la parte de este gap de
// paridad que Diego decidió dejar fuera de alcance por ahora.
export interface QuoteDetail {
  price: number | null;
  change: number | null;
  changePct: number | null;
  volume: number | null;
  marketCap: number | null;
  pe: number | null;
  week52Low: number | null;
  week52High: number | null;
  week52Pct: number | null;
  earningsDate: string | null;
  extPrice: number | null;
  extPct: number | null;
  extChange: number | null;
  extLabel: string | null;
  marketState: string | null;
  companyName: string | null;
  currency: string | null;
}

export function fmtVolume(v: number | null | undefined): string {
  if (v == null) return "—";
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(v);
}

export function fmtMarketCap(v: number | null | undefined): string {
  if (v == null) return "—";
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(0)}M`;
  return `$${v}`;
}

export function fmtEarningsDate(d: string | null | undefined, lang: "es" | "en" = "es"): string {
  if (!d) return "—";
  try {
    return new Date(`${d}T12:00:00`).toLocaleDateString(lang, { month: "short", day: "numeric" });
  } catch {
    return d;
  }
}

export function fmtPE(pe: number | null | undefined): string {
  return pe != null ? pe.toFixed(1) : "—";
}
