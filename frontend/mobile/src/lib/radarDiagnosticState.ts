// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): the PURE
// decision logic behind "Radar siempre abre" (P0). Zero React Native
// imports — stays unit-testable under this project's node-env jest
// config. The actual hook that calls the backend and feeds this
// classifier (useRadarDiagnostic.ts) lives separately and is not
// covered by these tests, same split as radarCatalog.ts/
// radarCatalogParse.ts above.
//
// Mirrors the backend's own state machine (screener.py's
// _is_presentable_diagnostic_snapshot/_degraded_diagnostic) and Web's
// client-side isUsableDiagnosticResponse/isFullDiagnostic checks — never
// re-derives new states, only classifies what the backend already
// honestly reports. Never fabricates data to fill a gap.
import {
  isFullDiagnostic,
  isUsableDiagnosticResponse,
  type CompanyDiagnosticData,
} from "./types/companyDiagnostic";

export type RadarDiagnosticState =
  | { kind: "loading" }
  | { kind: "full"; data: CompanyDiagnosticData }
  // Real backend "valuation_only"/"unavailable" degraded shapes, or a
  // response that parsed (has a real ticker) but isn't a full
  // diagnostic by isFullDiagnostic's stricter check (e.g. missing
  // score/pillarScores/valuation) — shown honestly, partial fields only,
  // never presented as complete.
  | { kind: "degraded"; data: CompanyDiagnosticData; reason: "valuation_only" | "unavailable" | "partial" }
  // Not a network/auth failure — the backend genuinely has no usable
  // content yet for this ticker (empty/malformed body with no real
  // ticker field at all).
  | { kind: "insufficient_data" }
  | { kind: "network_error"; retryable: true }
  | { kind: "session_expired" }
  | { kind: "auth_error" }
  // Nuvos Radar Freemium weekly-unlock gate (parity fix, 2026-12-29):
  // `locked`/`remaining`/`name`/`sector` come straight off the SAME
  // company-diagnostic response this hook already fetches — the minimal
  // teaser shape radar_access_service.py's locked_teaser() returns (see
  // backend). Mirrors Web's `!!data?.locked` check on this exact
  // endpoint (every one of its 8 phase pages). No score/valuation/
  // editorial content is ever present on this shape — never fabricated.
  | { kind: "locked"; ticker: string; name: string | null; sector: string | null; remaining: number };

export interface ClassifyInput {
  loading: boolean;
  data: unknown | null;
  error: { status?: number } | null;
}

/** Classifies a fetch outcome into one honest, renderable state. Order
 * matters: loading first (nothing else is known yet), then a definitive
 * HTTP error (401/403 get their own distinct UI, never a generic
 * "network error" — a session expiring mid-use must prompt re-login,
 * not just spin or retry forever), then a generic network/5xx error
 * (retryable), then the real data shape. */
export function classifyRadarDiagnostic(input: ClassifyInput): RadarDiagnosticState {
  if (input.loading) return { kind: "loading" };

  if (input.error) {
    const status = input.error.status;
    if (status === 401) return { kind: "session_expired" };
    if (status === 403) return { kind: "auth_error" };
    return { kind: "network_error", retryable: true };
  }

  if (!isUsableDiagnosticResponse(input.data)) {
    return { kind: "insufficient_data" };
  }

  const data = input.data;
  // Checked BEFORE dataAvailability/isFullDiagnostic — same precedence
  // as Web's page.tsx (`locked={!!data?.locked}`, read unconditionally,
  // before any other branch). `locked` is deliberately unconditional
  // here too, matching Web exactly: the same field name is also reused
  // by the older, unrelated VI-search-limit dimming mechanism
  // (screener.py's `company_diagnostic`, 2026-09-09) on a FULL
  // diagnostic, and Web's own check doesn't distinguish the two either
  // — replicating that exact behavior keeps both platforms identical
  // rather than introducing a Mobile-only rule Web doesn't have.
  if ((data as { locked?: unknown }).locked === true) {
    const teaser = data as { ticker: string; name?: string | null; sector?: string | null; remaining?: number };
    return {
      kind: "locked",
      ticker: teaser.ticker,
      name: teaser.name ?? null,
      sector: teaser.sector ?? null,
      remaining: typeof teaser.remaining === "number" ? teaser.remaining : 0,
    };
  }
  if (data.dataAvailability === "valuation_only") return { kind: "degraded", data, reason: "valuation_only" };
  if (data.dataAvailability === "unavailable") return { kind: "degraded", data, reason: "unavailable" };
  if (isFullDiagnostic(data)) return { kind: "full", data };
  // A usable response (real ticker) that isn't flagged degraded but also
  // doesn't satisfy isFullDiagnostic's stricter checks — an honest
  // "partial" classification rather than silently treating it as full
  // (which is exactly the crash class isFullDiagnostic's own 2026-10-20
  // fix exists to prevent) or as a hard failure (it IS real data, just
  // incomplete).
  return { kind: "degraded", data, reason: "partial" };
}
