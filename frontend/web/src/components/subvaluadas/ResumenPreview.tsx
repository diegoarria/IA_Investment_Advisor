"use client";

// ResumenPreview — Nuvos Radar "Resumen" prototype, FOURTH iteration / final
// polish pass (local dev only — NOT wired into the real ficha yet, NOT
// reachable by real users). Diego, 2026-11-12: "Entiende primero.
// Profundiza cuando quieras".
//
// Iteration 4 fixes exactly Diego's 4 flagged issues on top of iteration 3's
// approved layout/nav/style (content/data work from earlier rounds is
// unchanged):
//
// 1. Empty-space bug: the old 12-col CSS grid auto-placed multiple items
//    into shared row tracks, so a short item (the business-model opener)
//    got stretched to the height of whatever tall item landed in the same
//    row (the "Calidad del negocio" card) — `items-start` only controls
//    alignment WITHIN a cell, not the row-track height itself. Fixed by
//    collapsing each column into exactly ONE grid item (a flex column
//    holding all of that column's cards with its own gap), so row-track
//    matching no longer applies at all.
//
// 2. "Calidad del negocio" no longer renders `data.scoreLabel` (the
//    backend's composite string, which blends business quality with a
//    cheap/expensive verdict — real string, e.g. "Buen negocio, cara").
//    Replaced with a neutral, methodology-grounded explanation + a
//    breakdown of the REAL pillarScores, explicitly EXCLUDING the "value"
//    pillar (the one pillar that *is* about price attractiveness — leaving
//    it out of this specific card is what actually fixes the conflation,
//    not just hiding a label). No backend change, no new/fabricated score.
//
// 3. Contrast: `var(--dim)` (#2a3f58, ~1.8:1 against the card background —
//    fails WCAG AA even for large text) and `var(--muted)` (#546b85,
//    ~3.5:1 — fails the 4.5:1 normal-text AA threshold, though it clears
//    the 3:1 UI-component/large-text one) were both used for real body
//    copy (captions, methodology notes, chart labels, source chips,
//    section titles). Real body text now uses `var(--sub)` (#8fa3c0,
//    ~7.4:1 — clears AA with margin) throughout. `var(--muted)` is kept
//    only for genuine UI-chrome (icons, dividers, disabled nav labels —
//    WCAG explicitly exempts inactive controls from the contrast
//    requirement).
//
// 4. Price-vs-value card: removed the large colored circular icon + full-
//    width verdict pill ("Posiblemente sobrevalorada") as the dominant
//    element. Scenario numbers now lead; the % difference is a small,
//    inline, modestly-colored label next to the base-case figure — never
//    full-width, never icon-accented. Added an explicit assumptions
//    caveat and the real quote date when the API actually provides one
//    (`data.valuationAsOf`) — never a fabricated date; when that field is
//    absent (the normal case for a fresh full diagnostic), the caveat
//    states the price is a live quote without inventing a specific date.
//
// Content/data logic carried over unchanged from iteration 2-3: short
// business-model opener extracted from the real stored text (not
// invented), financial-period detail + full moat/risk evidence + sources
// behind ExpandRow accordions, SourceLinks renders citations as short
// clickable chips (never a raw URL in body text), top-3-of-N risks picked
// by materiality (fact_type=hecho + confidence=alta first, N may be fewer
// than 3 — never assume a fixed moat/risk count per Diego's standing
// editorial-materiality policy) with any remainder reported as deferred
// (not deleted from the content). Headlines: see ROUND 5 note below.
//
// Never fabricates a number or a new claim: every figure comes straight
// from `data` or the real editorial fixture; every headline is a
// rephrasing of real stored text, never a new claim; every date shown is a
// real field, never invented.
//
// ROUND 5 — "universalizar por ticker" (2026-11-12): generalized from
// GOOGL-only to any ticker. Removed the two hand-written GOOGL-specific
// headline-override tables (headlines are now always derived generically
// via headlineFrom, per Diego's "evita condicionales específicos como
// ticker === GOOGL"). Fixed the quality-score card's honesty gap Diego
// flagged: confirmed in company_diagnostic_service.py that the single
// `score` number is `round(sum(pillar_scores.values()) / 4)` — it DOES
// blend in the `value` (margin-of-safety) pillar at 25% weight, so titling
// it "Calidad del negocio" misrepresented it even with that pillar hidden
// from the breakdown. Renamed to "Score Nuvos" with an honest 4-axis
// explanation; the breakdown still shows only quality/trust/simplicity
// (the price axis has its own card below, not duplicated here). No
// algorithm change, no alternative score invented — same real `data.score`
// number, better-labeled.

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  TrendingUp, TrendingDown, Minus, AlertTriangle, ChevronDown, ChevronUp, ExternalLink, ArrowRight,
  Package, UserCircle, Swords, Target, Search, Lightbulb, Users, Layers, Pencil, Download,
} from "lucide-react";
import { IconSquare, GOLD, GlowCard, RingGauge, FinancialTrendsFreshnessPill, formatLeaderSinceDate, ShareClassInfoBadge } from "@/components/subvaluadas/radarUi";
import { RadarExportModal } from "@/components/subvaluadas/RadarExportModal";
import StockAvatar from "@/components/StockAvatar";
import { fmtPrice, fmtChange, fmtPct, changeColor } from "@/lib/types/stock";
import { _valuationStatus, _VERDICT_COLOR } from "@/components/subvaluadas/shared";
import type { FullCompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { splitQualitativeOpener, type QualitativeSummaryValue } from "@/lib/radarParagraphFormat";

type FactType = "hecho" | "interpretacion" | "escenario_hipotetico";
type Confidence = "alta" | "media" | "baja";

interface QualitativeMoat {
  type: string;
  explanation: string;
  explanation_en?: string;
  evidence: string;
  evidence_en?: string;
  weakening_factors: string;
  weakening_factors_en?: string;
  source_name: string;
  source_document_date: string | null;
  source_accessed_at: string | null;
  confidence: Confidence;
}

export interface QualitativeRisk {
  category: string;
  fact_type: FactType;
  explanation: string;
  explanation_en?: string;
  evidence: string;
  evidence_en?: string;
  watch_indicator: string;
  watch_indicator_en?: string;
  uncertainty: string;
  uncertainty_en?: string;
  source_name: string;
  source_document_date: string | null;
  source_accessed_at: string | null;
  confidence: Confidence;
}

export interface QualitativeContentDraft {
  ticker: string;
  review_status: string;
  is_current: boolean;
  // Editorial standard v1.0 (2027-01-01): these 8 fields carry EITHER the
  // legacy flat-prose TEXT shape (every row published/drafted before the
  // section schema) or the new structured-section array shape — see
  // QualitativeSummaryValue in radarParagraphFormat.ts. No current row
  // uses the new shape yet (the backend migration that would let one
  // exist is prepared but not applied), so every consumer must keep
  // handling the legacy string the way it always did; this widened type
  // only makes the OTHER shape representable, not the default.
  business_model_summary: QualitativeSummaryValue;
  business_model_summary_en?: QualitativeSummaryValue;
  sells_summary?: QualitativeSummaryValue;
  sells_summary_en?: QualitativeSummaryValue;
  customers_summary?: QualitativeSummaryValue;
  customers_summary_en?: QualitativeSummaryValue;
  moat_summary?: QualitativeSummaryValue;
  moat_summary_en?: QualitativeSummaryValue;
  moat: QualitativeMoat[];
  risks: QualitativeRisk[];
}

export const _FACT_TYPE_LABEL: Record<FactType, string> = {
  hecho: "Hecho",
  interpretacion: "Interpretación",
  escenario_hipotetico: "Escenario hipotético",
};
export const _FACT_TYPE_COLOR: Record<FactType, string> = {
  hecho: "#22c55e",
  interpretacion: "#D4A24C",
  escenario_hipotetico: "#8C97AD",
};
export const _CONFIDENCE_LABEL: Record<Confidence, string> = { alta: "Confianza alta", media: "Confianza media", baja: "Confianza baja" };
export const _CONFIDENCE_COLOR: Record<Confidence, string> = { alta: "#22c55e", media: "#D4A24C", baja: "#8C97AD" };
const _MOAT_TYPE_LABEL: Record<string, string> = {
  scale: "Escala y distribución",
  network_effect: "Efecto de red",
  switching_costs: "Costos de cambio",
  brand: "Marca",
  patents: "Patentes",
  regulatory: "Posición regulatoria",
};
export const _RISK_CATEGORY_LABEL: Record<string, string> = {
  competencia: "Competencia",
  regulacion: "Regulación",
  rentabilidad: "Rentabilidad",
  deuda_liquidez: "Deuda y liquidez",
  concentracion_clientes: "Concentración de clientes",
  tecnologia_disrupcion: "Tecnología y disrupción",
  ejecucion_operativa: "Ejecución operativa",
  riesgo_sectorial: "Riesgo del sector",
};

/** Truncates at a word boundary — the universal headline derivation for
 * every ticker (no per-company hand-written overrides: a prior GOOGL-only
 * round had those, removed on 2026-11-12 when this screen was generalized
 * to work with any ticker's real content, per Diego's "evita condicionales
 * específicos como ticker === GOOGL" instruction). A TRANSFORMATION of the
 * real stored text, never new prose. */
export function headlineFrom(text: string, maxLen = 100): string {
  if (!text) return "";
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  const window = clean.slice(0, maxLen + 20);
  const breakMatch = window.match(/^.{20,}?[.;—]/);
  if (breakMatch && breakMatch[0].length <= maxLen + 15) {
    return breakMatch[0].replace(/[.;—]$/, "").trim() + "…";
  }
  const cut = clean.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

/** Diego, 2026-12-02: "esto es un resumen, no puede haber más de 250
 * caracteres... sin que se corte la explicación" — unlike headlineFrom
 * (which cuts mid-sentence and appends "…"), this NEVER produces a
 * dangling fragment: it accumulates whole, real sentences (never
 * mid-sentence, never a fabricated ellipsis-cut) until the next one
 * would push past `softMax`, then stops. If even the FIRST real sentence
 * alone is longer than `softMax` (confirmed real for ~1/3 of the 63
 * published tickers, up to ~440 chars for COIN) that whole sentence is
 * still shown in full — a short, complete paragraph matters more than a
 * hard character ceiling. The "$45.2B"-style decimal-point case is
 * handled correctly (the regex requires whitespace/end-of-string right
 * after the sentence-ending punctuation, so "45.2" never triggers a
 * false break). */
export function summaryExcerpt(text: string, softMax = 250): string {
  const clean = (text ?? "").trim();
  if (!clean) return "";
  if (clean.length <= softMax) return clean;
  // 2026-12-03, real bug found live (DVA/CPRT both rendered as just "UU."
  // in production): the original `[^.!?]*[.!?]+(?:\s|$)` pattern assumed
  // EVERY period is followed by whitespace. A no-space abbreviation like
  // "EE.UU." breaks that — the period after "EE" is immediately followed
  // by "U", so the WHOLE pattern fails to match at every starting position
  // up through that point, and JS's exec() silently keeps advancing the
  // search position until it finds the next period that IS followed by
  // whitespace (the one after "UU."), discarding everything before it as
  // if it had never existed. Fixed with lazy any-character matching
  // (`[\s\S]*?`, which also spans a literal newline without needing the
  // `s`/dotall flag — unavailable at this project's ES2017 target) up to
  // a punctuation mark that's REALLY followed by whitespace/end, checked
  // via a zero-width lookahead so it can't "swallow" an internal
  // non-terminal period the way the old greedy negated-class version did
  // — confirmed against all 63 real published moat/opener texts
  // (including DVA's "EE.UU." case).
  //
  // A second real case surfaced in the same pass: "Dow Inc." IS followed
  // by whitespace, so the lookahead above accepts it as a complete
  // "sentence" on its own — it isn't one, it's an abbreviation ("Inc.")
  // that happens to have a space after it. `pending` merges any such
  // fragment shorter than 20 real chars into the NEXT regex match before
  // treating the combined chunk as a genuine sentence boundary — short
  // enough to rule out "Dow Inc." (8 chars) as a real thought, long
  // enough to never merge away a real short sentence. Confirmed against
  // all 63 real moat texts AND all 63 real opener texts (126 total, incl.
  // DVA's "EE.UU." and DOW's "Dow Inc." cases) with zero breakage before
  // shipping this fix.
  const sentenceRegex = /[\s\S]*?[.!?](?=\s|$)\s*/g;
  let acc = "";
  let pending = "";
  let match: RegExpExecArray | null;
  while ((match = sentenceRegex.exec(clean))) {
    pending += match[0];
    if (pending.trim().length < 20) continue;
    const candidate = acc + pending;
    if (candidate.trim().length > softMax && acc.trim().length > 0) break;
    acc = candidate;
    pending = "";
    if (acc.trim().length >= softMax) break;
  }
  return (acc || pending).trim() || clean;
}

function parensBalanced(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return depth <= 0;
}

/** Diego, 2026-12-03: "un texto cortitito... lo más corto posible" under
 * each risk title. Tested against all 262 real published risk texts
 * first: a true 50-80 char hard cap with zero cutting isn't reachable
 * (median first-clause length is ~194 chars) — this breaks on commas
 * too (not just sentence-ending punctuation) to get real median length
 * down to ~100, then strips a trailing connective mark (",", ";", ":",
 * "—") so a shortened clause reads as a deliberate short phrase, never
 * a visibly cut-off sentence. `parensBalanced` prevents stopping mid-
 * parenthetical (confirmed real case: "Costco compite ... (Sam's Club
 * de Walmart" without its closing ")" looked broken) — it keeps
 * extending past any softMax overage until parens close, never leaving
 * a dangling "(". Separate from summaryExcerpt (used for the fuller
 * business-model/moat paragraphs, which stay sentence-bounded) because
 * this one's target is deliberately much shorter and comma-aware. */
export function riskTitleExcerpt(text: string, softMax = 70): string {
  const clean = (text ?? "").trim();
  if (!clean) return "";
  if (clean.length <= softMax) return clean;
  const clauseRegex = /[\s\S]*?[,;:—.!?](?=\s|$)\s*/g;
  let acc = "";
  let pending = "";
  let match: RegExpExecArray | null;
  while ((match = clauseRegex.exec(clean))) {
    pending += match[0];
    if (pending.trim().length < 15) continue;
    const candidate = acc + pending;
    if (!parensBalanced(candidate)) continue;
    if (candidate.trim().length > softMax && acc.trim().length > 0) break;
    acc = candidate;
    pending = "";
    if (acc.trim().length >= softMax) break;
  }
  const result = (acc || pending).trim() || clean;
  return result.replace(/[,;:—]+$/, "").trim();
}

/** Splits the real, already-approved business_model_summary into: a short
 * plain-language opener (derived, not invented — the summary's own first
 * sentence(s) before any period-specific figures start), and the full
 * financial-period detail (kept 100% verbatim, just moved behind an expand
 * instead of shown inline by default). Thin wrapper over the shared,
 * shape-aware splitQualitativeOpener (radarParagraphFormat.ts) — kept as
 * its own named function (not inlined at the one call site) so the
 * "opener"/"detail" naming this file already uses stays put. Handles
 * BOTH the legacy flat-string shape (marker-based split, unchanged
 * behavior) and the new structured-section shape (first-paragraph
 * split) transparently. */
function splitBusinessSummary(raw: QualitativeSummaryValue): { opener: string; detail: QualitativeSummaryValue } {
  return splitQualitativeOpener(raw);
}

/** Picks the 3 most material risks for the Resumen summary (Diego, round 3:
 * "presentar los tres riesgos más relevantes en Resumen"). Ranks by
 * fact_type (hecho > interpretacion > escenario_hipotetico) then confidence
 * (alta > media > baja) — materiality + certainty drive prominence. The
 * other 2 are NOT deleted from the fixture, just not rendered here. */
function risksForSummary(risks: QualitativeRisk[]): { shown: { risk: QualitativeRisk; index: number }[]; deferredCount: number } {
  const factRank: Record<FactType, number> = { hecho: 0, interpretacion: 1, escenario_hipotetico: 2 };
  const confRank: Record<Confidence, number> = { alta: 0, media: 1, baja: 2 };
  const ranked = risks
    .map((risk, index) => ({ risk, index }))
    .sort((a, b) => factRank[a.risk.fact_type] - factRank[b.risk.fact_type] || confRank[a.risk.confidence] - confRank[b.risk.confidence]);
  return { shown: ranked.slice(0, 3), deferredCount: Math.max(0, risks.length - 3) };
}

// Diego, 2026-12-03: "diseño top top top nivel corporativo" for the
// Riesgos card. Real, structured fields already on every published
// risk (`category`, `fact_type`) — never a fabricated severity score —
// become the card's title and colored badge. Reuses the already-exported
// `_RISK_CATEGORY_LABEL` map (same one VigilarRiesgosPreview.tsx already
// imports) with a safe fallback for any unexpected future category, so
// this never crashes or silently drops a risk.
function riskCategoryLabel(category: string): string {
  return _RISK_CATEGORY_LABEL[category] ?? category.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

// `fact_type` is the real, already-researched materiality signal this
// session's own editorial ranking (risksForSummary above) already uses
// to decide ORDER — reused here as the visible badge too, instead of
// inventing a separate "Alto/Medio/Bajo" severity that doesn't exist in
// the real data. "Hecho" (an already-materialized, confirmed fact)
// carries the most weight; "Escenario hipotético" the least.
const RISK_FACT_TYPE_BADGE: Record<FactType, { label: string; color: string; bg: string }> = {
  hecho: { label: "Hecho confirmado", color: "#ef4444", bg: "rgba(239,68,68,0.12)" },
  interpretacion: { label: "Interpretación", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" },
  escenario_hipotetico: { label: "Escenario hipotético", color: "var(--sub)", bg: "rgba(127,127,127,0.1)" },
};

/** Parses a `source_name` field that embeds one or more "label: url"
 * citations separated by " ; " — real data already produced this shape in
 * the stored editorial content. Renders as short labels, never prints a
 * full URL in the body. */
export function parseSources(raw: string): { label: string; url: string | null }[] {
  if (!raw) return [];
  return raw
    .split(";")
    .map((seg) => seg.trim())
    .filter(Boolean)
    .map((seg) => {
      const match = seg.match(/https?:\/\/\S+/);
      const url = match ? match[0].replace(/[),.]+$/, "") : null;
      let label = url ? seg.replace(url, "") : seg;
      label = label.replace(/[:,]\s*$/, "").trim();
      if (!label && url) {
        try {
          label = new URL(url).hostname.replace(/^www\./, "");
        } catch {
          label = "Fuente";
        }
      }
      if (label.length > 34) label = label.slice(0, 32).trim() + "…";
      return { label: label || "Fuente", url };
    });
}

// Minimal real-field shapes for the journey-teaser grid below — only the
// fields actually read for a one-line teaser, never the full fixture
// shape (that stays owned by each phase's own file). Optional/nullable
// throughout: every non-GOOGL ticker (and GOOGL itself before these load)
// legitimately has neither of these yet.
interface LeadershipTeaserData { ceo?: { name?: string; since?: string; photo_url?: string | null } }
interface IndustryTeaserData {
  competitors?: { segment?: string; rivals?: string[] }[];
  // Real, sourced market-share breakdown — optional and per-segment (same
  // `segment` key as `competitors`, matched at render time), since not
  // every industry has a cleanly quantifiable share (a diversified
  // industrial conglomerate, for instance, genuinely may not). Absent for
  // every ticker until real research populates it — never fabricated to
  // fill the gap. Global scope by default; a single-country scope only
  // when that's genuinely the company's real, relevant market.
  market_share?: {
    segment?: string;
    scope?: string;
    // `ticker` is optional and only ever a REAL, verified stock symbol for
    // that named company (sometimes its real parent, e.g. "Optum Rx" ->
    // UNH) — never guessed. Absent for names with no confidently-known
    // ticker (a private company, or a foreign listing not confirmed to
    // resolve via this app's logo CDN) — StockAvatar's own graceful
    // fallback (initials) handles that case, never a broken image.
    rows?: { name?: string; percentage?: number; is_company?: boolean; ticker?: string }[];
  }[];
}

/** $ formatting consistent with every other phase file's own local copy of
 * this exact helper (Fase 2/3/4) — never a new convention. */
function fmtMoneyTeaser(value: number | null | undefined): string {
  if (value == null) return "";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(abs / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B`;
  return `$${Math.round(abs / 1e6).toLocaleString("en-US")}M`;
}

// Same real "up good / down bad" colors as the valuation verdict's
// _VERDICT_COLOR (undervalued/overvalued) — reused here for a plain
// year-over-year delta, not a valuation judgment.
const TEASER_DELTA_UP = "#22c55e";
const TEASER_DELTA_DOWN = "#ef4444";

/** Real year-over-year change between the last two non-null values in an
 * oldest->newest array — same discipline as EntenderFinanzasPreview's own
 * yoyDelta (duplicated locally rather than cross-imported, this file's own
 * established convention — see that file's doc comment). `kind: "pct"` for
 * $ figures, `kind: "pp"` for a metric that's already a %. Null when there
 * aren't two real points to compare — never fabricated. */
function yoyDeltaTeaser(values: (number | null)[] | undefined, kind: "pct" | "pp"): number | null {
  if (!values) return null;
  const idxs: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] != null) idxs.push(i);
  if (idxs.length < 2) return null;
  const prev = values[idxs[idxs.length - 2]] as number;
  const last = values[idxs[idxs.length - 1]] as number;
  if (kind === "pp") return last - prev;
  if (prev === 0) return null;
  return ((last - prev) / Math.abs(prev)) * 100;
}

/** Compact delta chip for a teaser tile — same semantic colors as the full
 * Fase 2 stat tiles, just smaller. */
function MiniDeltaChip({ delta, kind }: { delta: number | null; kind: "pct" | "pp" }) {
  if (delta == null) return null;
  const flat = Math.abs(delta) < 0.05;
  const Icon = flat ? Minus : delta > 0 ? TrendingUp : TrendingDown;
  const color = flat ? "var(--sub)" : delta > 0 ? TEASER_DELTA_UP : TEASER_DELTA_DOWN;
  return (
    <span className="inline-flex items-center gap-0.5" style={{ color }}>
      <Icon className="w-3 h-3" />
      <span className="text-[11.5px] font-bold">{delta > 0 ? "+" : ""}{delta.toFixed(1)}{kind === "pp" ? "pp" : "%"}</span>
    </span>
  );
}

/** Diego, 2026-12-02: "ponlas en una misma línea horizontal... mete a cada
 * una en una respectiva caja con buen diseño" — same boxed-tile language
 * as Fase 2's own full-size StatTile (EntenderFinanzasPreview.tsx),
 * scaled down to fit 3 across this narrower teaser card. Real figure +
 * real year-over-year delta only; a tile with no delta (not enough real
 * history) simply omits that row rather than showing a fabricated one. */
function MiniStatBox({ label, value, delta, deltaKind }: {
  label: string; value: string; delta: number | null; deltaKind: "pct" | "pp";
}) {
  return (
    <div className="rounded-xl px-3 py-3.5 flex-1 min-w-0" style={{ background: "rgba(127,127,127,0.06)", border: "1px solid var(--border)" }}>
      <p className="text-[10.5px] font-bold uppercase truncate" style={{ color: "var(--sub)" }}>{label}</p>
      <p className="text-[19px] font-black tracking-tight truncate mt-0.5" style={{ color: "var(--text)" }}>{value}</p>
      {delta != null && <div className="mt-1.5"><MiniDeltaChip delta={delta} kind={deltaKind} /></div>}
    </div>
  );
}

/** Compact dual-bar visual (ingresos + FCF, up to 3 most recent real
 * years) for the "Entender las finanzas" teaser tile — same visual
 * language as Fase 2's full chart, scaled down for a small card.
 * `showFcf=false` renders revenue-only bars (financial-sector tickers). */
/** Diego, 2026-12-02: "quiero que aquí agregues fotos reales de los
 * líderes" — a real CEO headshot when one is on file (`photo_url`,
 * sourced into the existing published `leadership.ceo` JSON, never
 * fabricated), with the SAME graceful fallback discipline as
 * StockAvatar's own logo path: if there's no photo_url, or the real URL
 * 404s/fails to load, fall back to the plain initials circle this tile
 * already had — never a broken image icon, never a placeholder stand-in
 * presented as if it were a real photo. */
function CeoAvatar({ name, photoUrl }: { name: string; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt={name}
        className="w-20 h-20 rounded-full object-cover shrink-0"
        style={{ border: "2px solid rgba(140,151,173,0.4)" }}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div className="w-20 h-20 rounded-full flex items-center justify-center shrink-0 text-[22px] font-black"
         style={{ background: "rgba(140,151,173,0.18)", color: "#8C97AD", border: "2px solid rgba(140,151,173,0.4)" }}>
      {initials}
    </div>
  );
}

function MiniDualBars({ years, revenue, fcf, showFcf }: {
  years: string[]; revenue: (number | null)[]; fcf: (number | null)[] | undefined; showFcf: boolean;
}) {
  const rows = years
    .map((y, i) => ({ year: y, revenue: revenue[i], fcf: showFcf ? fcf?.[i] ?? null : null }))
    .filter((r) => r.revenue != null)
    .slice(-3);
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => Math.max(r.revenue ?? 0, r.fcf ?? 0)));
  return (
    // Diego, 2026-12-02: "extiende estas columnas a lo largo de todo el
    // espacio que está vacío... ajustado a sus respectivos tamaños" — the
    // bar area now grows (flex-1) to fill whatever vertical room this
    // card's own real content leaves (varies per company, since text
    // length/KPI count differ), with each bar's height still a real,
    // proportional % of that space based on its own value vs. the row's
    // max — never a fixed pixel height that left blank space above it.
    <div className="flex items-end gap-2 flex-1 min-h-[90px]">
      {rows.map((r) => (
        <div key={r.year} className="flex-1 flex flex-col items-center justify-end h-full gap-1.5 min-w-0">
          <div className="flex items-end gap-0.5 justify-center w-full flex-1">
            <div className="rounded-sm" style={{ width: showFcf ? "45%" : "70%", height: `${Math.max(8, ((r.revenue ?? 0) / max) * 100)}%`, background: "#6FAE7D" }} />
            {showFcf && (
              <div className="rounded-sm" style={{ width: "45%", height: `${Math.max(8, (Math.max(r.fcf ?? 0, 0) / max) * 100)}%`, background: "#8B93B0" }} />
            )}
          </div>
          <span className="text-[11.5px] font-semibold" style={{ color: "var(--sub)" }}>{r.year}</span>
        </div>
      ))}
    </div>
  );
}

/** Diego, 2026-12-02: real market-share breakdown for the industry
 * teaser — a compact bar-list, the company's own row highlighted in
 * green, real rivals in neutral gray, real percentages only (never
 * normalized/forced to sum to 100, since the real source may only cover
 * the top few players). Renders nothing if there are no real rows. */
function MiniMarketShareBars({ scope, rows }: {
  scope?: string;
  rows: { name?: string; percentage?: number; is_company?: boolean; ticker?: string }[];
}) {
  const real = rows.filter((r): r is { name: string; percentage: number; is_company?: boolean; ticker?: string } => !!r.name && r.percentage != null);
  if (real.length === 0) return null;
  const max = Math.max(...real.map((r) => r.percentage));
  return (
    <div className="rounded-xl px-3 py-2.5 mt-2.5" style={{ background: "rgba(127,127,127,0.05)", border: "1px solid var(--border)" }}>
      <p className="text-[10px] font-black uppercase tracking-wide mb-2" style={{ color: "var(--sub)" }}>
        Parte del mercado{scope ? ` (${scope})` : ""}
      </p>
      <div className="space-y-1.5">
        {real.slice(0, 4).map((row) => (
          <div key={row.name} className="flex items-center gap-2">
            {/* Diego, 2026-12-03: "agregale los logos de los competidores,
               pequeños" — real logo only when a verified ticker is on
               file; StockAvatar's own fallback (initials) handles a
               missing/unresolved logo, never a broken image. */}
            {row.ticker && <StockAvatar ticker={row.ticker} px={16} />}
            <span
              className="text-[12px] font-semibold w-[110px] leading-tight shrink-0"
              style={{ color: row.is_company ? "var(--text)" : "var(--sub)" }}
            >
              {row.name}
            </span>
            <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ background: "rgba(127,127,127,0.14)" }}>
              <div className="h-full rounded-full" style={{ width: `${(row.percentage / max) * 100}%`, background: row.is_company ? "#22c55e" : "#8B93B0" }} />
            </div>
            <span className="text-[12px] font-black w-[42px] text-right shrink-0" style={{ color: "var(--text)" }}>~{row.percentage}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Same real-data, rule-based one-liner as EntenderFinanzasPreview's own
 * financialInterpretationLine (duplicated locally per this file's own
 * convention of not cross-importing small visual/text helpers between
 * phase files) — revenue/margin trend direction + FCF sign, never AI-
 * generated, never a fabricated sentence when there isn't enough real
 * history. */
function financialInterpretationTeaser(
  ft: NonNullable<FullCompanyDiagnosticData["financialTrends"]>, isBank: boolean,
): string | null {
  const parts: string[] = [];
  const revValid = ft.revenue.filter((v): v is number => v != null);
  if (revValid.length >= 2) {
    const delta = revValid[revValid.length - 1] - revValid[0];
    parts.push(delta > 0 ? "ingresos en crecimiento" : delta < 0 ? "ingresos en contracción" : "ingresos estables");
  }
  const marginValid = ft.netMargin.filter((v): v is number => v != null);
  if (marginValid.length >= 2) {
    const delta = marginValid[marginValid.length - 1] - marginValid[0];
    parts.push(
      delta > 0.5 ? "margen neto mejorando" : delta < -0.5 ? "margen neto bajo presión" : "margen neto estable",
    );
  }
  if (!isBank) {
    const fcfValid = ft.fcfReported.filter((v): v is number => v != null);
    const lastFcf = fcfValid.length > 0 ? fcfValid[fcfValid.length - 1] : null;
    if (lastFcf != null) parts.push(lastFcf > 0 ? "flujo de caja libre positivo" : "flujo de caja libre negativo");
  }
  if (parts.length === 0) return null;
  return `En resumen: ${parts.join(", ")}.`;
}

/** Diego, 2026-11-15 ("resumas todo lo que contienen las 6 fases... buen
 * diseño gráfico... sin mucho texto"): a compact, clickable 6-tile teaser
 * grid. Round 2 ("lo de abajo quitarlo y meterlo dentro de lo nuevo"):
 * each tile now absorbs the real content that used to live in its own
 * separate card further down the page (business opener + revenue split +
 * top moat for "negocio"; price/scenarios/Score Nuvos for "valuación"; a
 * 2nd risk headline for "riesgos") — "un poco más extenso pero resumido",
 * never the full depth each phase's own screen already shows. Every line
 * is derived from the SAME real data/editorial content each phase itself
 * already displays for this ticker — never a new fact, never fabricated
 * for a ticker that lacks the real source. Icons reuse each phase's own
 * established choice for visual continuity with the phases themselves.
 *
 * Score Nuvos placement: folded into the "Valuación" tile rather than
 * given its own 7th tile or a separate card — it's the one piece that
 * doesn't map to a single phase (it blends quality/trust/value/simplicity
 * across 4 axes), but its "value" axis is specifically the margin-of-
 * safety-vs-price dimension, the closest real conceptual home among the
 * 6 phases. Same real `data.score`/`data.badges` fields, never recomputed. */
// Diego, 2026-11-18 ("quiero algo al nivel Google/Microsoft/Apple... que
// corrompa la vista"): real bento-grid redesign — asymmetric card spans
// chosen by content importance (not a uniform grid, not auto-flow
// masonry), `GlowCard`'s gradient/tinted-border treatment (the same
// premium surface already used elsewhere in Nuvos Radar, e.g. the score
// hero) instead of flat `var(--raised)` boxes, and small real-data visuals
// per tile (progress bars, mini trend bars, a price-vs-range bar, chips)
// in place of plain paragraphs. Every number/string is still the exact
// same real field as before — this only changes composition and surface
// treatment, never the data.
const T_LABEL = "text-[15.5px] font-extrabold";
const T_PRIMARY = "text-[15.5px] leading-6 font-medium"; // the one lead sentence per tile
const T_SECONDARY = "text-[14.5px] leading-6"; // supporting detail, at most one per tile
const T_MICRO = "text-[11.5px] font-bold uppercase tracking-wide"; // tiny labels/captions only
const T_STAT = "text-[15.5px] font-black tabular-nums"; // bold numbers inside a tile body

function TileHeader({ icon, tint, label }: { icon: ReactNode; tint: string; label: string }) {
  return (
    <div className="flex items-center gap-2.5 mb-3">
      <IconSquare size={36} color={tint}>{icon}</IconSquare>
      <span className={T_LABEL} style={{ color: "var(--text)" }}>{label}</span>
    </div>
  );
}

/** Horizontal Cons.↔Base↔Optim. band with the real current price marked on
 * it — the same "one glance tells the story" device `_PriceVsScenariosBar`
 * (shared.tsx) uses for the full Nuvos Fair Value panel, reimplemented
 * compactly here for the 3 plain numbers this teaser already has
 * (`data.valuation.conservative/baseFairValue/optimistic`, a different,
 * simpler shape than that panel's Bear/Base/Bull scenario objects — not
 * worth importing/adapting for 3 numbers). Real values only, no new ones. */
function ValuationRangeBar({
  conservative, base, optimistic, price,
}: { conservative: number | null; base: number | null; optimistic: number | null; price: number | null }) {
  if (conservative == null || base == null || optimistic == null || price == null || price <= 0) return null;
  const rawMin = Math.min(conservative, base, optimistic);
  const rawMax = Math.max(conservative, base, optimistic);
  const pad = (rawMax - rawMin) * 0.15 || rawMax * 0.1 || 1;
  const min = rawMin - pad;
  const max = rawMax + pad;
  const span = max - min || 1;
  const pctOf = (v: number) => Math.min(100, Math.max(0, ((v - min) / span) * 100));
  const markers: { label: string; value: number }[] = [
    { label: "Cons.", value: conservative }, { label: "Base", value: base }, { label: "Optim.", value: optimistic },
  ];
  return (
    <div className="mt-5 mb-7 relative">
      <div className="h-2.5 rounded-full" style={{ background: "linear-gradient(90deg, #DD6E63, #D4A24C, #4FA695)" }} />
      {markers.map((m) => (
        <div key={m.label} className="absolute top-0 -translate-x-1/2 flex flex-col items-center" style={{ left: `${pctOf(m.value)}%` }}>
          <div className="w-0.5 h-2.5 rounded-full" style={{ background: "rgba(10,15,26,0.4)" }} />
          <p className="text-[10px] font-bold whitespace-nowrap mt-1" style={{ color: "var(--sub)" }}>{m.label}</p>
          <p className="text-[11px] font-black tabular-nums whitespace-nowrap" style={{ color: "var(--text)" }}>{fmtPrice(m.value)}</p>
        </div>
      ))}
      <div className="absolute -top-6 -translate-x-1/2 flex flex-col items-center" style={{ left: `${pctOf(price)}%` }}>
        <span className="text-[10px] font-black tabular-nums rounded-full px-2 py-0.5 whitespace-nowrap" style={{ background: "var(--text)", color: "var(--card)" }}>
          Hoy {fmtPrice(price)}
        </span>
        <div className="w-0.5 h-3" style={{ background: "var(--text)" }} />
      </div>
    </div>
  );
}

/** Diego, 2026-11-15 ("resumas todo lo que contienen las 6 fases... buen
 * diseño gráfico... sin mucho texto"): a compact, clickable teaser grid.
 * Round 2 ("lo de abajo quitarlo y meterlo dentro de lo nuevo"): each tile
 * absorbs the real content that used to live in its own separate card
 * further down the page. Round 3, 2026-11-18 ("nivel Google/Microsoft/
 * Apple"): real bento composition — Negocio+Finanzas share a wide top row,
 * Líderes/Industria/Riesgos form an equal-weight middle row, Valuación
 * gets a full-width hero row with its own range-bar visual. Every line is
 * derived from the SAME real data/editorial content each phase itself
 * already displays for this ticker — never a new fact, never fabricated
 * for a ticker that lacks the real source.
 *
 * Score Nuvos is NOT in this grid — Round 3 moved it into the page header
 * instead (a `RingGauge`, next to the company identity), its more natural
 * home now that it's no longer squeezed into the Valuación tile's text. */
function JourneyTeaserGrid({
  data, editorial, leadership, industry, status, topRisks, deferredRiskCount, opener, basePath = "/subvaluadas/resumen-preview",
}: {
  data: FullCompanyDiagnosticData;
  editorial: QualitativeContentDraft | null;
  leadership: LeadershipTeaserData | null;
  industry: IndustryTeaserData | null;
  status: ReturnType<typeof _valuationStatus>;
  topRisks: { risk: QualitativeRisk; index: number }[];
  deferredRiskCount: number;
  opener: string;
  basePath?: string;
}) {
  const sortedRevenue = [...data.revenueBreakdown].sort((a, b) => b.percentage - a.percentage);
  // Same real classification the backend's own valuation engine uses (see
  // EntenderFinanzasPreview's own isFinancialSector/doc comment) — FCF
  // reads structurally differently for a deposit-taking bank/insurer, so
  // this tile's dual-bar chart and FCF stat drop to revenue-only for them,
  // same gating discipline as the full Fase 2 phase.
  const isBankTeaser = data.sectorModelNote?.sector_type === "financial";
  const ft = data.financialTrends;
  const firstYear = ft?.years?.[0];
  const lastIdx = ft ? ft.years.length - 1 : -1;
  const lastYear = ft?.years?.[lastIdx];
  const firstRevenue = ft?.revenue?.[0];
  const lastRevenue = ft?.revenue?.[lastIdx];
  const hasRevenueTrend = ft && firstYear && lastYear && firstYear !== lastYear && firstRevenue != null && lastRevenue != null;
  const lastRealFt = (arr?: (number | null)[]) => {
    if (!arr) return null;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i] != null) return arr[i] as number;
    }
    return null;
  };
  const lastNetMargin = lastRealFt(ft?.netMargin);
  const lastFcf = lastRealFt(ft?.fcfReported);
  // FCF's own real year — not assumed to be the same index as revenue's
  // (a ticker can have a real revenue figure for the latest year but a
  // still-unreported FCF figure, or vice versa).
  const lastFcfYear = (() => {
    if (!ft?.fcfReported) return undefined;
    for (let i = ft.fcfReported.length - 1; i >= 0; i--) {
      if (ft.fcfReported[i] != null) return ft.years[i];
    }
    return undefined;
  })();
  // Same gate used to decide whether this tile shows ANY real trend content
  // (revenue bars or the margin/FCF line below) — the freshness note must
  // never appear on its own when there's nothing it's describing.
  const showsAnyFinancialTrendsContent = Boolean(hasRevenueTrend) || lastNetMargin != null || lastFcf != null;
  const financeInterpretation = ft ? financialInterpretationTeaser(ft, isBankTeaser) : null;
  // Diego, 2026-12-03: real bug found live on PEP — the default "top"
  // segment (last/first in competitors[]) picked "Botanas saladas"
  // (snacks), which has no real market_share entry, so the old fallback
  // (`?? market_share?.[0]`) grabbed a DIFFERENT segment's real data
  // ("Bebidas carbonatadas") and showed it under the wrong rivals/
  // sentence — Coca-Cola/Pepsi bars under a "compite en botanas saladas"
  // headline. A second, bigger version of the same bug: trying to match
  // market_share's `segment` string against an EXISTING competitors[]
  // segment exactly (confirmed live: 19 of 21 published tickers' default
  // "top" competitor segment didn't literally match their market_share
  // segment's own label, and for 8 of those, NO competitors[] segment
  // matched at all, which would have silently hidden the whole panel).
  // Fixed properly: when real market_share data exists, it is now the
  // single source of truth for the sentence, the rival pills, AND the
  // bars — never cross-referenced against competitors[] at all, so there
  // is no string to fail to match. competitors[]/topCompetitorRow is only
  // used as the fallback when a ticker has no market_share data yet.
  const topMarketShare = industry?.market_share?.[0];
  const topCompetitorRow = industry?.competitors?.[industry.competitors.length - 1] ?? industry?.competitors?.[0];
  const topMoat = editorial && editorial.moat.length > 0 ? editorial.moat[0] : null;
  const { conservative, baseFairValue, optimistic, currentPrice, validationStatus } = data.valuation;
  const diffColor = status ? _VERDICT_COLOR[status.verdict] : "var(--sub)";
  const DiffIcon = status?.verdict === "undervalued" ? TrendingUp : status?.verdict === "overvalued" ? TrendingDown : Minus;

  return (
    <div className="mb-5">
      <SectionTitle>El recorrido guiado de Nuvos Radar</SectionTitle>
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
        {/* Row 1 — Negocio (ancho) + Finanzas */}
        <a href={`${basePath}/${data.ticker}/entender-negocio`} className="block sm:col-span-2 transition-transform hover:-translate-y-0.5">
          <GlowCard tint={GOLD} className="h-full">
            <TileHeader icon={<Package className="w-[18px] h-[18px]" style={{ color: GOLD }} />} tint={GOLD} label="Entender el negocio" />
            {opener && (
              <p className="text-[14.5px] font-black mb-1.5" style={{ color: "var(--text)" }}>
                ¿Cómo gana dinero {data.companyName}?
              </p>
            )}
            <p className={T_PRIMARY} style={{ color: "var(--text)" }}>
              {opener ? summaryExcerpt(opener) : "Qué vende y cómo gana dinero."}
            </p>
            {sortedRevenue.length > 0 && (
              <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border)" }}>
                <p className={`${T_MICRO} mb-2.5`} style={{ color: "var(--sub)" }}>De dónde viene el dinero</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3">
                  {sortedRevenue.slice(0, 4).map((row) => (
                    <div key={row.category}>
                      <div className="flex justify-between items-start gap-2">
                        <span className={T_SECONDARY} style={{ color: "var(--sub)" }}>{row.category}</span>
                        <span className="text-[14.5px] font-black shrink-0" style={{ color: "var(--text)" }}>{row.percentage.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 rounded-full overflow-hidden mt-1.5" style={{ background: "rgba(127,127,127,0.14)" }}>
                        <div className="h-full rounded-full" style={{ width: `${row.percentage}%`, background: GOLD }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {topMoat && (
              <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border)" }}>
                <div className="flex items-center gap-2 mb-1.5">
                  <Lightbulb className="w-[18px] h-[18px]" style={{ color: GOLD }} />
                  <p className="text-[14.5px] font-black" style={{ color: "var(--text)" }}>Ventaja competitiva</p>
                </div>
                <p className={T_SECONDARY} style={{ color: "var(--sub)" }}>{summaryExcerpt(topMoat.explanation)}</p>
              </div>
            )}
            <div className="flex justify-end mt-4">
              <span className="text-[12.5px] font-bold" style={{ color: GOLD }}>Explorar negocio completo →</span>
            </div>
          </GlowCard>
        </a>

        <a href={`${basePath}/${data.ticker}/entender-finanzas`} className="block transition-transform hover:-translate-y-0.5">
          <GlowCard tint="#5B9BD5" className="h-full flex flex-col">
            <TileHeader icon={<TrendingUp className="w-[18px] h-[18px]" style={{ color: "#5B9BD5" }} />} tint="#5B9BD5" label="Entender las finanzas" />
            {hasRevenueTrend ? (
              <>
                <div className="flex gap-2">
                  <MiniStatBox
                    label={`Ingresos ${lastYear ?? ""}`}
                    value={fmtMoneyTeaser(lastRevenue)}
                    delta={yoyDeltaTeaser(ft?.revenue, "pct")}
                    deltaKind="pct"
                  />
                  {lastNetMargin != null && (
                    <MiniStatBox
                      label="Margen neto"
                      value={`${lastNetMargin.toFixed(0)}%`}
                      delta={yoyDeltaTeaser(ft?.netMargin, "pp")}
                      deltaKind="pp"
                    />
                  )}
                  {!isBankTeaser && lastFcf != null && (
                    <MiniStatBox
                      label={`FCF ${lastFcfYear ?? ""}`}
                      value={fmtMoneyTeaser(lastFcf)}
                      delta={yoyDeltaTeaser(ft?.fcfReported, "pct")}
                      deltaKind="pct"
                    />
                  )}
                </div>
                {ft && (
                  <div className="mt-3 flex-1 flex flex-col min-h-0">
                    <MiniDualBars years={ft.years} revenue={ft.revenue} fcf={ft.fcfReported} showFcf={!isBankTeaser} />
                  </div>
                )}
                {financeInterpretation && (
                  <p className="text-[12.5px] leading-5 mt-2.5 pt-2.5" style={{ color: "var(--sub)", borderTop: "1px solid var(--border)" }}>
                    {financeInterpretation}
                  </p>
                )}
              </>
            ) : (
              <p className={T_PRIMARY} style={{ color: "var(--text)" }}>
                Si está vendiendo más, ganando dinero y generando efectivo.
              </p>
            )}
            {showsAnyFinancialTrendsContent && (
              <div className="flex items-center justify-between gap-2 mt-auto pt-3">
                <FinancialTrendsFreshnessPill period={ft?._earningsPeriodAsOf} />
                <span className="text-[12px] font-bold shrink-0" style={{ color: "#5B9BD5" }}>Ver análisis completo →</span>
              </div>
            )}
          </GlowCard>
        </a>

        {/* Row 2 — Líderes / Industria / Riesgos, peso equivalente */}
        <a href={`${basePath}/${data.ticker}/conocer-liderazgo`} className="block transition-transform hover:-translate-y-0.5">
          <GlowCard tint="#8C97AD" className="h-full">
            <TileHeader icon={<UserCircle className="w-[18px] h-[18px]" style={{ color: "#8C97AD" }} />} tint="#8C97AD" label="Conocer a sus líderes" />
            <div className="flex items-start gap-3.5">
              {leadership?.ceo?.name && <CeoAvatar name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} />}
              <div className="pt-1">
                <p className={T_PRIMARY} style={{ color: "var(--text)" }}>
                  {leadership?.ceo?.name ? `${leadership.ceo.name} dirige la empresa y decide en qué gastar el dinero.` : "Quién dirige la empresa y qué hace con el dinero."}
                </p>
                {leadership?.ceo?.since && (
                  <p className="text-[12.5px] mt-0.5" style={{ color: "var(--sub)" }}>CEO desde {formatLeaderSinceDate(leadership.ceo.since)}</p>
                )}
              </div>
            </div>
          </GlowCard>
        </a>

        <a href={`${basePath}/${data.ticker}/entender-industria`} className="block transition-transform hover:-translate-y-0.5">
          <GlowCard tint="#C97B63" className="h-full">
            <TileHeader icon={<Swords className="w-[18px] h-[18px]" style={{ color: "#C97B63" }} />} tint="#C97B63" label="Entender la industria" />
            <p className={T_PRIMARY} style={{ color: "var(--text)" }}>
              {topMarketShare?.segment
                ? `Compite en ${topMarketShare.segment.toLowerCase()}.`
                : topCompetitorRow?.rivals?.length
                  ? `Compite en ${(topCompetitorRow.segment ?? "su mercado").toLowerCase()}.`
                  : "Contra quién compite y qué podría cambiar su mercado."}
            </p>
            {topMarketShare?.segment ? (
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                {(topMarketShare.rows ?? [])
                  .filter((r): r is { name: string; percentage?: number; is_company?: boolean } => !!r.name && !r.is_company)
                  .slice(0, 3)
                  .map((r) => (
                    <span key={r.name} className="text-[12px] font-bold rounded-full px-2.5 py-1" style={{ background: "rgba(201,123,99,0.14)", color: "#C97B63" }}>{r.name}</span>
                  ))}
              </div>
            ) : (
              !!topCompetitorRow?.rivals?.length && (
                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {topCompetitorRow.rivals.slice(0, 3).map((r) => (
                    <span key={r} className="text-[12px] font-bold rounded-full px-2.5 py-1" style={{ background: "rgba(201,123,99,0.14)", color: "#C97B63" }}>{r}</span>
                  ))}
                </div>
              )
            )}
            {topMarketShare?.rows && <MiniMarketShareBars scope={topMarketShare.scope} rows={topMarketShare.rows} />}
          </GlowCard>
        </a>

        <a href={`${basePath}/${data.ticker}/riesgos-a-vigilar`} className="block transition-transform hover:-translate-y-0.5">
          <GlowCard tint="#f59e0b" className="h-full flex flex-col">
            <div className="flex items-center justify-between mb-1">
              <TileHeader icon={<AlertTriangle className="w-[18px] h-[18px]" style={{ color: "#f59e0b" }} />} tint="#f59e0b" label="Riesgos principales" />
              {topRisks.length > 0 && (
                <span className="text-[11px] font-bold rounded-full px-2.5 py-1 shrink-0" style={{ background: "rgba(245,158,11,0.12)", color: "#f59e0b" }}>
                  {topRisks.length + deferredRiskCount} identificado{topRisks.length + deferredRiskCount === 1 ? "" : "s"}
                </span>
              )}
            </div>
            {topRisks.length > 0 ? (
              <div>
                {/* Diego, 2026-12-03: title + a real, very short excerpt
                   (riskTitleExcerpt — comma-aware, parenthesis-safe, never
                   cut mid-word) so the card doesn't sit empty, while the
                   full explanation still only lives in the full phase and
                   "Ver todos los riesgos". */}
                {topRisks.map(({ risk }, i) => {
                  const badge = RISK_FACT_TYPE_BADGE[risk.fact_type];
                  return (
                    <div key={i} className={i > 0 ? "pt-2.5 mt-2.5" : ""} style={i > 0 ? { borderTop: "1px solid var(--border)" } : undefined}>
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-[14.5px] font-black" style={{ color: "var(--text)" }}>{riskCategoryLabel(risk.category)}</p>
                        <span className="text-[10.5px] font-bold rounded-full px-2 py-0.5 shrink-0 whitespace-nowrap" style={{ background: badge.bg, color: badge.color }}>
                          {badge.label}
                        </span>
                      </div>
                      <p className={`${T_SECONDARY} mt-0.5`} style={{ color: "var(--sub)" }}>{riskTitleExcerpt(risk.explanation)}</p>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className={T_PRIMARY} style={{ color: "var(--text)" }}>Qué podría salir mal y qué vigilar.</p>
            )}
            {topRisks.length > 0 && (
              <div className="flex justify-end mt-auto pt-3">
                <span className="text-[12px] font-bold" style={{ color: "#f59e0b" }}>Ver todos los riesgos →</span>
              </div>
            )}
          </GlowCard>
        </a>

        {/* Row 3 — Valuación, hero a todo el ancho */}
        <a href={`${basePath}/${data.ticker}/entender-valuacion`} className="block sm:col-span-2 md:col-span-3 transition-transform hover:-translate-y-0.5">
          <GlowCard tint={GOLD} strong className="h-full">
            <div className="flex items-center justify-between mb-1">
              <TileHeader icon={<Target className="w-[18px] h-[18px]" style={{ color: GOLD }} />} tint={GOLD} label="Valuación" />
              {status && (
                <div className="flex items-center gap-1.5 rounded-full px-3 py-1.5 shrink-0" style={{ background: `${diffColor}1a` }}>
                  <DiffIcon className="w-4 h-4" style={{ color: diffColor }} />
                  <span className="text-[13px] font-bold" style={{ color: diffColor }}>
                    {status.pct.toFixed(0)}% {status.verdict === "overvalued" ? "sobre" : status.verdict === "undervalued" ? "bajo" : "cerca de"} el valor estimado
                  </span>
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-6 items-center mt-2">
              <div>
                <p className={T_MICRO} style={{ color: "var(--sub)" }}>Precio actual</p>
                <p className="text-4xl font-black tabular-nums mt-1" style={{ color: "var(--text)" }}>
                  {currentPrice != null ? fmtPrice(currentPrice) : "N/D"}
                </p>
                <ValuationRangeBar conservative={conservative} base={baseFairValue} optimistic={optimistic} price={currentPrice} />
              </div>
            </div>
            {validationStatus === "under_review" && (
              <p className={`${T_MICRO} normal-case`} style={{ color: "#ef4444" }}>
                En revisión: son datos reales, pero todavía no los confirmamos.
              </p>
            )}
          </GlowCard>
        </a>
      </div>
    </div>
  );
}

export function Pill({ label, color }: { label: string; color: string }) {
  return (
    <span
      className="px-2 py-[3px] rounded-full text-[10px] font-extrabold uppercase tracking-wide shrink-0"
      style={{ color, background: `${color}1f`, border: `1px solid ${color}55` }}
    >
      {label}
    </span>
  );
}

export function SourceLinks({ raw }: { raw: string }) {
  const sources = parseSources(raw);
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-2.5">
      {sources.map((s, i) =>
        s.url ? (
          <a
            key={i}
            href={s.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold"
            style={{ background: "var(--raised)", color: "var(--sub)", border: "1px solid var(--border)" }}
          >
            {s.label} <ExternalLink className="w-2.5 h-2.5" style={{ color: "var(--muted)" }} />
          </a>
        ) : (
          <span key={i} className="inline-flex items-center px-2 py-1 rounded-lg text-[10px] font-bold" style={{ background: "var(--raised)", color: "var(--sub)" }}>
            {s.label}
          </span>
        )
      )}
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <p className="text-[13px] font-black uppercase tracking-wide mb-3" style={{ color: "var(--sub)" }}>{children}</p>;
}

/** Collapsed-by-default row: a short headline + chevron, expands to reveal
 * the full original content. Core de-densifying primitive — nothing long
 * renders without one of these. Touch target is the full-width button
 * (≥44px tall via py-3 + line-height) so it stays comfortable on mobile. */
export function ExpandRow({ headline, eyebrow, eyebrowColor, children, defaultOpen = false }: {
  headline: string; eyebrow?: string; eyebrowColor?: string; children: ReactNode; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="py-3" style={{ borderTop: "1px solid var(--border)" }}>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="w-full flex items-start justify-between gap-2.5 text-left min-h-[44px]">
        <div className="min-w-0">
          {eyebrow && <p className="text-[10px] font-extrabold uppercase tracking-wide mb-1" style={{ color: eyebrowColor ?? "var(--sub)" }}>{eyebrow}</p>}
          <p className="text-[13.5px] leading-5 font-semibold" style={{ color: "var(--text)" }}>{headline}</p>
        </div>
        {open ? <ChevronUp className="w-4 h-4 mt-0.5 shrink-0" style={{ color: "var(--muted)" }} /> : <ChevronDown className="w-4 h-4 mt-0.5 shrink-0" style={{ color: "var(--muted)" }} />}
      </button>
      {open && <div className="mt-2.5 pl-0.5">{children}</div>}
    </div>
  );
}

// Nav bar integrated into the header. Diego, 2026-11-15 ("las 7 fases
// reemplazan estos botones"): replaced the old 4-tab Resumen/Valuación/
// Riesgos/Mi-tesis bar with direct access to the 7 guided-journey phases —
// the full Valuación/Riesgos/Mi-tesis tabs still exist and still work,
// they're just reached from inside the phases ("profundizar" links) instead
// of a top-level button here. `active` keeps its old prop type/call sites
// untouched (Resumen/Valuación/Riesgos/Mi-tesis all still pass "resumen"/
// "valuacion"/"riesgos"/"tesis" unmodified) — none of those match a phase
// key, so no pill highlights on those 4 screens, which is correct: none of
// them *is* one of the 7 phases. Horizontal scroll on narrow screens
// (flex-nowrap + overflow-x-auto) instead of cramming 7 pills into one row.
// Exported (round 6 — Valuación tab) so other screens can render the same
// nav slot instead of forking a second copy.
// Diego, 2026-12-03: "diseño top top top nivel corporativo... tipo
// robinhood, apple, uber, spotify" for the header — this nav bar gets
// a real icon per tab and the active one highlighted in a solid green
// pill (same "Platform brand green" token, var(--accent-l), already
// used elsewhere this session), matching the reference's visual
// weight. `active` was previously declared but never actually used to
// highlight anything (`void active`); now it genuinely drives the
// highlight for every one of this component's real callers (Resumen,
// and the 3 other screens that already pass a real matching key:
// Riesgos/Valuación/Mi tesis). Widened to cover all 7 real destination
// keys, not just 3 of them, plus "resumen" (no tab highlighted there,
// since Resumen isn't itself one of these 7 destinations).
//
// Diego, 2026-12-04: "mejora el diseño por mil veces... nivel
// corporativo alto" — same 7 destinations/labels/icons, same prop
// contract, purely a visual pass. The flat single-color pill is
// replaced with the same depth language used elsewhere on this screen
// (var(--grad-green)/var(--shadow-accent-sm)/var(--shadow-lg), all
// pre-existing tokens — no new ones invented): a layered glass
// container (card->raised gradient, --border-s, --shadow-lg) holding
// pills that go from flat/muted at rest to a glossy gradient-filled,
// glow-lit, lifted state when active — the same raised/depressed
// language a premium native tab bar (iOS/Robinhood-style) uses, not
// just a color swap.
export function TabNav({ active, ticker, basePath = "/subvaluadas/resumen-preview", lang = "es" }: {
  active: "resumen" | "negocio" | "finanzas" | "lideres" | "industria" | "valuacion" | "riesgos" | "tesis";
  ticker: string;
  basePath?: string;
  lang?: string;
}) {
  const [exportOpen, setExportOpen] = useState(false);
  const phases: { key: string; label: string; href: string; icon: ReactNode }[] = [
    { key: "negocio", label: "Negocio", href: `${basePath}/${ticker}/entender-negocio`, icon: <Package className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "finanzas", label: "Finanzas", href: `${basePath}/${ticker}/entender-finanzas`, icon: <TrendingUp className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "lideres", label: "Líderes", href: `${basePath}/${ticker}/conocer-liderazgo`, icon: <Users className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "industria", label: "Industria", href: `${basePath}/${ticker}/entender-industria`, icon: <Layers className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "valuacion", label: "Valuación", href: `${basePath}/${ticker}/entender-valuacion`, icon: <Target className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "riesgos", label: "Riesgos", href: `${basePath}/${ticker}/riesgos-a-vigilar`, icon: <AlertTriangle className="w-5 h-5" strokeWidth={2.25} /> },
    { key: "tesis", label: "Mi tesis", href: `${basePath}/${ticker}/construir-tesis`, icon: <Pencil className="w-5 h-5" strokeWidth={2.25} /> },
  ];
  return (
    <>
      <div
        className="flex gap-1 p-[7px] rounded-[22px] w-full overflow-x-auto"
        style={{
          background: "linear-gradient(180deg, var(--card) 0%, var(--raised) 100%)",
          border: "1px solid var(--border-s)",
          boxShadow: "var(--shadow-lg), inset 0 1px 0 rgba(255,255,255,0.025)",
          scrollbarWidth: "none",
        }}
      >
        {phases.map((p) => {
          const isActive = p.key === active;
          return (
            <a key={p.key} href={p.href} className="flex-1 min-w-[100px]">
              <span
                className={
                  "w-full px-4 py-3 rounded-2xl text-[15px] font-bold tracking-[0.005em] " +
                  "transition-all duration-200 ease-out flex items-center gap-2 justify-center " +
                  "min-h-[50px] whitespace-nowrap " +
                  (isActive
                    ? "scale-[1.015]"
                    : "text-[color:var(--muted)] hover:text-[color:var(--text)] hover:bg-[color:var(--border)]")
                }
                style={isActive
                  ? {
                      background: "var(--grad-green)",
                      color: "#06120c",
                      boxShadow: "var(--shadow-accent-sm), inset 0 1px 0 rgba(255,255,255,0.3), inset 0 -1px 2px rgba(0,0,0,0.08)",
                    }
                  : undefined}
              >
                {p.icon}
                {p.label}
              </span>
            </a>
          );
        })}
        <button
          onClick={() => setExportOpen(true)}
          title="Exportar análisis"
          className="shrink-0 flex items-center justify-center min-h-[50px] w-[50px] rounded-2xl text-[color:var(--muted)] hover:text-[color:var(--text)] hover:bg-[color:var(--border)] transition-all duration-200"
        >
          <Download className="w-5 h-5" strokeWidth={2.25} />
        </button>
      </div>
      {exportOpen && (
        <RadarExportModal ticker={ticker} lang={lang} onClose={() => setExportOpen(false)} />
      )}
    </>
  );
}

// Diego, 2026-11-16: "una barra de búsqueda arriba para buscar más
// empresas" — "arriba a la izquierda". The real app's own ticker-search
// endpoint (`/api/market/search`, `screenerApi.searchTickers`) requires a
// real logged-in session (`get_current_user_id`, no guest fallback) —
// wrong fit for this public/no-login preview tree, where every other
// screen deliberately works without auth. Rather than calling an endpoint
// that would 401 for a guest, or fabricating a fake ticker list for
// autocomplete, this is a simple direct-entry box: type a real ticker,
// press Enter, navigate straight to its real Resumen preview. No ticker
// data invented — it just jumps to `/subvaluadas/resumen-preview/{TICKER}`,
// the same real route every other screen already uses; that page itself
// honestly shows real data or an honest empty state depending on what
// exists for that ticker, exactly as it already does today.
function TickerSearchBar() {
  const router = useRouter();
  const [value, setValue] = useState("");

  const go = () => {
    const ticker = value.trim().toUpperCase();
    if (!ticker) return;
    router.push(`/subvaluadas/resumen-preview/${encodeURIComponent(ticker)}`);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      className="flex items-center gap-2 rounded-full pl-3 pr-1.5 py-1.5 mb-4 w-fit"
      style={{ background: "var(--raised)", border: "1px solid var(--border)" }}
    >
      <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--sub)" }} />
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Buscar otra empresa o ticker…"
        className="text-[12.5px] bg-transparent outline-none w-44 sm:w-56"
        style={{ color: "var(--text)" }}
      />
      <button
        type="submit"
        className="text-[11px] font-bold rounded-full px-3 py-1 shrink-0"
        style={{ background: "rgba(212,162,76,0.15)", color: GOLD }}
      >
        Ir
      </button>
    </form>
  );
}

export function ResumenPreview({ data, editorial, leadership = null, industry = null, basePath = "/subvaluadas/resumen-preview" }: {
  data: FullCompanyDiagnosticData;
  editorial: QualitativeContentDraft | null;
  leadership?: LeadershipTeaserData | null;
  industry?: IndustryTeaserData | null;
  basePath?: string;
}) {
  const { baseFairValue, currentPrice } = data.valuation;
  const status = _valuationStatus(baseFairValue, currentPrice);
  const { opener } = editorial ? splitBusinessSummary(editorial.business_model_summary) : { opener: "" };
  const { shown: topRisks, deferredCount } = editorial ? risksForSummary(editorial.risks) : { shown: [], deferredCount: 0 };
  const isDevPreview = basePath === "/subvaluadas/resumen-preview";

  return (
    <div className="max-w-[1180px] mx-auto pb-10">
      {isDevPreview && editorial?.review_status !== "published" && (
        <div
          className="rounded-xl px-3.5 py-2.5 mb-4 text-[11.5px] font-bold text-center"
          style={{ background: "rgba(212,162,76,0.12)", border: "1px dashed rgba(212,162,76,0.5)", color: "#D4A24C" }}
        >
          Vista previa interna — contenido editorial en borrador ({editorial?.review_status ?? "sin contenido"}), no visible para usuarios reales.
        </div>
      )}

      {isDevPreview && <TickerSearchBar />}

      {/* ── Encabezado: identidad, Score Nuvos y navegación ──
          2026-12-03: "diseño top top top nivel corporativo... tipo
          robinhood, apple, uber, spotify" — redesigned to match
          Diego's reference screenshot. One element from that reference
          still has no real backing field anywhere in this app's data
          model and is deliberately left out rather than fabricated: a
          confidence badge ("Media") next to the sector. The daily
          price-change line ("+0.85% (+2.46)") that was ALSO missing a
          field as of 2026-12-03 is now real (2026-12-09, Diego: "quiero
          que los precios... muestren su movimiento constante del día")
          — `currentPriceChange`/`currentPriceChangePercent` come from
          the same live quote already fetched for `currentPrice` itself
          (fh_quote, backend), never a fabricated/estimated value; absent
          whenever that quote call genuinely failed. Everything else here
          (name, ticker, exchange, sector, price, valuation %, the two
          real prices being compared, and the score) is a real field
          already in scope. */}
      <div className="flex flex-col gap-5 mb-6">
        <div className="flex items-center gap-3.5 min-w-0">
          <StockAvatar ticker={data.ticker} px={56} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-[26px] font-black tracking-tight truncate leading-tight" style={{ color: "var(--text)" }}>{data.companyName}</p>
              <ShareClassInfoBadge ticker={data.ticker} />
            </div>
            <p className="text-[13.5px] mt-1" style={{ color: "var(--sub)" }}>
              {data.ticker} · {data.exchange} · {data.sector}
            </p>
            {currentPrice != null && (
              <div className="flex items-baseline gap-2 mt-1 flex-wrap">
                <p className="text-xl font-black" style={{ color: "var(--text)" }}>{fmtPrice(currentPrice)}</p>
                {data.valuation?.currentPriceChange != null && data.valuation?.currentPriceChangePercent != null && (
                  <p className="text-[13px] font-bold tabular-nums" style={{ color: changeColor(data.valuation.currentPriceChange) }}>
                    {fmtChange(data.valuation.currentPriceChange)} ({fmtPct(data.valuation.currentPriceChangePercent)})
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {status && (
            <GlowCard tint={_VERDICT_COLOR[status.verdict]} strong className="!p-5">
              <div className="flex items-center gap-2.5 mb-4">
                <IconSquare color={_VERDICT_COLOR[status.verdict]} size={34}>
                  {(() => {
                    const Icon = status.verdict === "undervalued" ? TrendingUp : status.verdict === "overvalued" ? TrendingDown : Minus;
                    return <Icon className="w-4 h-4" style={{ color: _VERDICT_COLOR[status.verdict] }} />;
                  })()}
                </IconSquare>
                <p className="text-[11.5px] font-black uppercase tracking-wider" style={{ color: "var(--muted)" }}>Precio vs. valor estimado</p>
              </div>
              <div className="flex items-baseline gap-3 flex-wrap mb-2.5">
                <span className="text-[42px] font-black tracking-tight leading-none" style={{ color: _VERDICT_COLOR[status.verdict] }}>
                  {status.verdict === "overvalued" ? "+" : status.verdict === "undervalued" ? "-" : "±"}{status.pct.toFixed(1)}%
                </span>
                <span
                  className="rounded-full px-3 py-1.5 text-[12px] font-black"
                  style={{ background: `${_VERDICT_COLOR[status.verdict]}26`, color: _VERDICT_COLOR[status.verdict] }}
                >
                  {status.verdict === "overvalued" ? "Más cara de lo que vale" : status.verdict === "undervalued" ? "Más barata de lo que vale" : "Cerca de lo que vale"}
                </span>
              </div>
              {currentPrice != null && baseFairValue != null && (
                <p className="text-[14px] font-bold" style={{ color: "var(--sub)" }}>
                  <span style={{ color: "var(--text)" }}>{fmtPrice(currentPrice)}</span> actual vs. <span style={{ color: "var(--text)" }}>{fmtPrice(baseFairValue)}</span> estimado
                </p>
              )}
            </GlowCard>
          )}

          <GlowCard tint={GOLD} strong className="!p-5 flex items-center gap-5">
            <RingGauge score={data.score} size={88} stroke={8}>
              <span className="text-[28px] font-black leading-none" style={{ color: "var(--text)" }}>{data.score}</span>
              <span className="text-[9px] font-black uppercase tracking-wide mt-0.5" style={{ color: "var(--muted)" }}>/100</span>
            </RingGauge>
            <div className="min-w-0">
              <p className="text-[17px] font-black tracking-tight" style={{ color: "var(--text)" }}>Score Nuvos</p>
              <p className="text-[11.5px] font-black uppercase tracking-wider mt-0.5" style={{ color: GOLD }}>Calidad empresarial</p>
              <p className="text-[12.5px] mt-1.5 leading-snug" style={{ color: "var(--sub)" }}>Qué tan buena es la empresa en general.</p>
              <a
                href={`${basePath}/${data.ticker}/entender-valuacion`}
                className="text-[12.5px] font-black mt-2 inline-flex items-center gap-1 group"
                style={{ color: "var(--accent-l)" }}
              >
                Ver componentes
                <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
              </a>
            </div>
          </GlowCard>
        </div>
      </div>

      {/* Diego, 2026-11-15 ("resumas todo lo que contienen las 6 fases...
          buen diseño gráfico... sin mucho texto"): reemplaza el banner de
          un solo enlace por una grilla compacta de las 6 fases (hasta
          Riesgos — Mi tesis, Fase 7, queda fuera de este resumen a
          propósito), cada una con su propio dato real como adelanto. */}
      <JourneyTeaserGrid
        data={data}
        editorial={editorial}
        leadership={leadership}
        industry={industry}
        status={status}
        topRisks={topRisks}
        deferredRiskCount={deferredCount}
        opener={opener}
        basePath={basePath}
      />
    </div>
  );
}
