// Nuvos Radar Mobile — Fase 11 (integración del punto de entrada,
// 2026-12-10): PURE decision logic for what `app/subvaluadas/index.tsx`
// should render/do, given the dynamic catalog's real state and an
// optional `ticker` route param. Zero React Native imports, stays
// unit-testable.
//
// P0 discipline, fail-closed (this phase's own explicit requirement,
// tightened 2026-12-10 after a real integrity review): the old Radar
// ("legacy") is reached ONLY when the catalog genuinely, successfully
// loaded real instruments AND the specific ticker in question is
// honestly not one of them. Every other catalog outcome — a fetch
// FAILURE, or an unexpected EMPTY response (the catalog call
// succeeded but returned zero instruments, which should never happen
// for a real published set) — produces an honest "catalog
// unavailable" decision instead, never a silent fall-through to
// legacy. This applies identically whether a `ticker` param is
// present or not: an empty/failed catalog is just as untrustworthy
// for "is this ticker published" as it is for "what should the
// browse list show".
import { resolveRadarInstrument } from "./resolveRadarInstrument";
import type { RadarCatalogEntry } from "./radarCatalogParse";
import type { RadarCatalogState } from "./radarCatalog";

export type RadarEntryDecision =
  | { kind: "loading" }
  | { kind: "catalog_error"; message: string }
  // Fetch succeeded but came back with zero real instruments — never
  // trusted as "this ticker isn't published" and never shown as a
  // normal empty browse list; always a distinct, retryable "catálogo
  // no disponible" state.
  | { kind: "catalog_unavailable" }
  // Guaranteed non-empty — `catalog_unavailable` above is what a
  // genuinely empty result becomes instead.
  | { kind: "catalog"; instruments: RadarCatalogEntry[] }
  | { kind: "redirect"; ticker: string }
  | { kind: "legacy"; ticker: string };

export function decideRadarEntry(input: {
  tickerParam: string | null | undefined;
  catalogState: RadarCatalogState;
}): RadarEntryDecision {
  const { tickerParam, catalogState } = input;

  if (catalogState.status === "loading") return { kind: "loading" };
  if (catalogState.status === "error") return { kind: "catalog_error", message: catalogState.message };
  // `status === "empty"` is radarCatalog.ts's own explicit signal for
  // this case. The second check is purely defensive — fail-closed even
  // if a future caller ever constructs a "ready" state with an empty
  // array by mistake, rather than relying on that invariant holding
  // elsewhere.
  if (catalogState.status === "empty" || catalogState.instruments.length === 0) {
    return { kind: "catalog_unavailable" };
  }

  const instruments = catalogState.instruments;
  const trimmedTicker = (tickerParam ?? "").trim();

  if (!trimmedTicker) {
    return { kind: "catalog", instruments };
  }

  const resolved = resolveRadarInstrument(trimmedTicker, instruments);
  if (resolved.status === "resolved") {
    return { kind: "redirect", ticker: resolved.ticker };
  }
  // "ambiguous" (a free-text name matching 2+ published companies) is
  // not a real scenario for a ticker route param in practice (every
  // real caller passes an actual ticker symbol, which Step 1 of the
  // resolver matches directly whenever it's published) — treated the
  // same as "not_found": this specific string isn't a published
  // ticker, so the old screen is still a valid destination for it —
  // ONLY reached here because `instruments` is confirmed real and
  // non-empty above.
  return { kind: "legacy", ticker: trimmedTicker.toUpperCase() };
}
