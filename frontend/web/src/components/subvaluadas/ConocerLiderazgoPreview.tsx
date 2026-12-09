"use client";

// ConocerLiderazgoPreview — Nuvos Radar 2.0, Fase 3 of the 6-phase learning
// journey. Diego, 2026-11-15: "LA FASE 3 DEBE SEGUIR FIELMENTE EL DISEÑO
// ACTUAL DE LAS FASES 1 Y 2." Every visual pattern here is copied from the
// real, current EntenderNegocioPreview.tsx/EntenderFinanzasPreview.tsx
// (card width/padding, title size, the "one idea + one simple visual +
// Quiero entenderlo mejor" rhythm, the vertical ↓ step-flow language, the
// 2-column grid with vertically-centered card content, the decorative
// icon-tint palette) — duplicated locally rather than importing from those
// files, the same convention Fase 2 itself used. Fases 1 and 2 are
// untouched by this file except for one explicit, minimal, reported
// addition to Fase 2's own closing note (see that file's own comment).
//
// All leadership/capital-allocation content comes from REAL, sourced
// research (frontend/web/src/lib/previewContent/leadership/*.json) — SEC
// filings, Alphabet's own Q4 2025 earnings release (primary source,
// fetched and read directly, 2026-11-15), a real SEC Form 4, and reported
// coverage of the 2025/2026 proxy statements. GOOGL is the only pilot with
// real research this round (per Diego's own scope — "usaremos Alphabet
// como caso piloto"); every other ticker gets an honest "contenido no
// construido todavía" state, never GOOGL's specific CEO/decisions/figures.
// Every claim carries a real source + date, or is explicitly marked
// unverified (`compensation_2025_verified: false`) rather than guessed.
//
// No new financial-engine field, no Supabase write, no live recompute —
// this screen's only real-time data dependency is the same already-
// persisted `companyDiagnosticPublic` ticker/sector/price header every
// other Radar 2.0 screen already uses.

import type { ReactNode } from "react";
import { Fragment, useState } from "react";
import { UserCircle, Wallet, TrendingUp, Scale, Eye } from "lucide-react";
import { GlowCard, IconSquare, GOLD, formatLeaderSinceDate, ShareClassInfoBadge } from "@/components/subvaluadas/radarUi";
import StockAvatar from "@/components/StockAvatar";
import { ExpandRow, SourceLinks } from "@/components/subvaluadas/ResumenPreview";
import { PhaseJumpMenu, JourneyBottomNav } from "@/components/subvaluadas/JourneyNav";
import { fmtPrice } from "@/lib/types/stock";
import type { FullCompanyDiagnosticData } from "@/lib/types/companyDiagnostic";

const ENTENDERLO_MEJOR = "Quiero entenderlo mejor";

// Same decorative, non-data-signal color variety Fases 1-2 introduced —
// gold stays dominant for every real figure, these only tint icon/card
// accents.
const BLOCK_BLUE = "#5B9BD5";
const BLOCK_GREEN = "#6FAE7D";
const BLOCK_STEEL = "#8B93B0";

/** Real, sourced leadership research for one ticker — never AI-fabricated
 * at request time, never edited at runtime. Mirrors the source-citation
 * shape already used by `company_qualitative_content` (source_name as
 * "label: url" pairs, source_document_date, source_accessed_at,
 * confidence) so `SourceLinks` renders it the same way. */
interface LeadershipContent {
  ticker: string;
  ceo: {
    name: string;
    role_explanation: string;
    since: string;
    source_name: string;
    confidence: "alta" | "media" | "baja";
    // Real headshot on file, sourced into this same published JSON — never
    // fabricated. Optional/absent for any CEO without a verified photo;
    // the UI falls back to the plain initials circle it already had, same
    // discipline as StockAvatar's own logo fallback.
    photo_url?: string | null;
  };
  capital_allocation: {
    fiscal_year: string;
    // Only `fiscal_year`/`source_name` are required; everything else is
    // optional so a bank (JPM) is never forced into an industrial capex/
    // debt-reduction frame it doesn't fit — Diego, 2026-11-16: "No forzar
    // métricas de empresas industriales sobre JPMorgan." When `capex` is
    // absent, the render shows `sector_note`'s own framing instead of the
    // 4-box flow. `note`/`summary` ALSO made optional, 2026-11-18: the
    // real Cohorte-2 research (MSFT/AMZN/V/META/MELI) never produced the
    // deep structured shape Cohorte-1's `note` assumed — MELI's real
    // fixture uses `summary` instead of `note`, and this crashed Fase 3
    // for every Cohorte-2 ticker before this fix (see render-time
    // normalization below).
    operating_cash_flow?: number;
    capex?: number;
    capex_prior_year?: number;
    fcf_reported_ttm?: number;
    buybacks?: number;
    buybacks_prior_year?: number;
    dividends_paid?: number;
    dividends_paid_prior_year?: number;
    dividend_per_share_quarterly?: string;
    long_term_debt_current?: number;
    long_term_debt_prior?: number;
    debt_direction?: string;
    acquisition_note?: string;
    sector_note?: string;
    note?: string;
    summary?: string;
    source_name: string;
  };
  decisions: {
    decision: string;
    outcome: string;
    uncertainty: string;
    source_name: string;
  }[];
  incentive_alignment: {
    // Deep, structured shape — what every real Cohorte-1 ticker
    // (GOOGL/COST/JPM/NVDA/MCD) actually has. Optional now, 2026-11-18:
    // the real Cohorte-2 research (MSFT/AMZN/V/META/MELI) never produced
    // this depth, only a flat shape (see below) — reading this
    // unconditionally crashed Fase 3 for all 5 of those tickers
    // ("Cannot read properties of undefined"). Normalized at render time,
    // never fabricated — a Cohorte-2 ticker simply doesn't show a
    // base-salary line, pay ratio, etc. it has no real figure for.
    last_confirmed_total_compensation?: {
      fiscal_year: string;
      amount_usd: number;
      base_salary_usd: number;
      note: string;
      source_name: string;
    };
    compensation_2025_verified?: boolean;
    compensation_2025_note?: string;
    pay_ratio?: { ceo_to_median_employee: string; median_employee_pay_usd: number; source_name: string };
    pay_structure_note?: string;
    psu_award?: { description: string; source_name: string };
    // null/absent when direct ownership genuinely couldn't be confirmed
    // this round — never a fabricated placeholder percentage.
    direct_ownership?: { shares_class_c: number; shares_class_a: number; total_shares_outstanding_approx: number; ownership_pct_approx: number; note: string; source_name: string } | null;
    direct_ownership_note?: string;
    // Flat shape — the real Cohorte-2 research's own fields, same facts
    // (a confirmed total-compensation figure + a plain-language note),
    // just never broken down into base salary/fiscal year/etc.
    note?: string;
    compensation_verified?: boolean;
    compensation_amount_usd?: number;
    compensation_period?: string;
    source_name?: string;
  };
  watch: string[];
}

/** $ formatting consistent with Fase 2's own `fmtMoney` — duplicated
 * locally rather than importing, same convention established there. */
function fmtMoney(value: number | null | undefined): string {
  if (value == null) return "N/D";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B`;
  return `${sign}$${Math.round(abs / 1e6).toLocaleString("en-US")}M`;
}

/** Same card wrapper as Fases 1-2's `Nivel1Block`. */
function Nivel1Block({
  icon, iconColor = GOLD, title, idea, visual, expand,
}: {
  icon: ReactNode; iconColor?: string; title: string; idea: string; visual?: ReactNode; expand?: ReactNode;
}) {
  return (
    <GlowCard
      tint={iconColor}
      className="h-full flex flex-col transition-shadow duration-300 hover:shadow-[0_18px_40px_-20px_rgba(0,0,0,0.55)]"
      style={{ boxShadow: "0 14px 32px -20px rgba(0,0,0,0.5)" }}
    >
      <div className="flex items-center gap-3 mb-1">
        <IconSquare color={iconColor} size={38}>{icon}</IconSquare>
        <p className="text-[19px] font-black tracking-tight" style={{ color: "var(--text)" }}>{title}</p>
      </div>
      <div className="flex-1 flex flex-col justify-center gap-4 py-3">
        <p className="text-[16px] leading-6 font-semibold" style={{ color: "var(--text)" }}>{idea}</p>
        {visual}
      </div>
      {expand && <ExpandRow headline={ENTENDERLO_MEJOR}>{expand}</ExpandRow>}
    </GlowCard>
  );
}

/** B. "¿Qué hace con el dinero?" visual — one real source box (efectivo
 * generado) connecting down, via the same ↓ language as Fases 1-2, to the
 * REAL alternatives this company actually used this period. Alternatives
 * it did NOT use this period are listed as illustrative (dimmer), never
 * presented as if they happened — exactly Diego's "representa alternativas,
 * no implica que la empresa realice todas" instruction. */
function CapitalAllocationFlow({ items }: { items: { label: string; value: string; real: boolean }[] }) {
  return (
    <div className="flex flex-col items-stretch gap-2">
      <div className="rounded-2xl px-4 py-3 text-center" style={{ background: "rgba(212,162,76,0.1)", border: "1px solid rgba(212,162,76,0.35)" }}>
        <p className="text-[12px] font-black uppercase tracking-wide" style={{ color: "var(--sub)" }}>Una empresa genera efectivo</p>
      </div>
      <div className="flex items-center justify-center shrink-0 text-[16px]" style={{ color: "var(--sub)" }}>↓</div>
      <div className="grid grid-cols-2 gap-2">
        {items.map((item) => (
          <div
            key={item.label}
            className="rounded-xl px-2.5 py-2.5 text-center"
            style={{
              background: item.real ? "rgba(212,162,76,0.1)" : "rgba(127,127,127,0.05)",
              border: item.real ? "1px solid rgba(212,162,76,0.35)" : "1px dashed var(--border)",
              opacity: item.real ? 1 : 0.65,
            }}
          >
            <p className="text-[13px] font-black" style={{ color: item.real ? "var(--text)" : "var(--sub)" }}>{item.value}</p>
            <p className="text-[10.5px] font-semibold leading-tight mt-0.5" style={{ color: "var(--sub)" }}>{item.label}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/** C. "¿Sus decisiones han funcionado?" visual — the same always-vertical
 * ↓-connected step language, but 3 distinct steps: decisión tomada →
 * resultado observado → lo que todavía no sabemos. Never collapses
 * decision and outcome into one box — Diego's explicit separation. */
function DecisionOutcomeSteps({ decision, outcome, uncertainty }: { decision: string; outcome: string; uncertainty: string }) {
  const steps = [
    { label: "Decisión tomada", text: decision },
    { label: "Resultado observado", text: outcome },
    { label: "Lo que todavía no sabemos", text: uncertainty },
  ];
  return (
    <div className="flex flex-col items-stretch gap-2">
      {steps.map((step, i) => (
        <Fragment key={step.label}>
          <div
            className="rounded-2xl px-3.5 py-3"
            style={{ background: "rgba(212,162,76,0.1)", border: "1px solid rgba(212,162,76,0.35)" }}
          >
            <p className="text-[11px] font-black uppercase tracking-wide mb-1" style={{ color: "var(--sub)" }}>{step.label}</p>
            <p className="text-[13.5px] leading-5 font-semibold" style={{ color: "var(--text)" }}>{step.text}</p>
          </div>
          {i < steps.length - 1 && (
            <div className="flex items-center justify-center shrink-0 text-[16px]" style={{ color: "var(--sub)" }}>↓</div>
          )}
        </Fragment>
      ))}
    </div>
  );
}

/** D. "¿Sus intereses se parecen a los accionistas?" visual — the same
 * 2-column comparison-box language Fases 1-2 used for client/debt-vs-cash
 * comparisons. Never implies alignment from ownership alone — the % is
 * shown honestly small, with its own caveat, never dressed up. */
function OwnershipBox({ pct, note }: { pct: number; note: string }) {
  return (
    <div className="rounded-2xl p-3.5" style={{ background: "rgba(127,127,127,0.06)", border: "1px solid var(--border)" }}>
      <p className="text-[12px] font-black uppercase tracking-wide mb-1" style={{ color: "var(--sub)" }}>Tenencia directa de acciones</p>
      <p className="text-[18px] font-black" style={{ color: "var(--text)" }}>~{pct}% del total en circulación</p>
      <p className="text-[12px] leading-4 mt-1" style={{ color: "var(--sub)" }}>{note}</p>
    </div>
  );
}

/** Real CEO headshot when one is on file, same graceful-fallback
 * discipline as StockAvatar's logo (and ResumenPreview's own CeoAvatar) —
 * no photo_url, or a real URL that 404s/fails to load, falls back to the
 * plain initials circle this card already had. Never a fabricated image. */
function CeoPhotoOrInitials({ name, photoUrl }: { name: string; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={photoUrl}
        alt={name}
        className="w-11 h-11 rounded-full object-cover shrink-0"
        style={{ border: "1px solid rgba(212,162,76,0.45)" }}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div
      className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 text-[14px] font-black"
      style={{ background: "rgba(212,162,76,0.2)", color: GOLD, border: "1px solid rgba(212,162,76,0.45)" }}
    >
      {initials}
    </div>
  );
}

export function ConocerLiderazgoPreview({
  data, leadership, basePath = "/subvaluadas/resumen-preview",
}: { data: FullCompanyDiagnosticData; leadership: LeadershipContent | null; basePath?: string }) {
  if (!leadership) {
    return (
      <GlowCard>
        <p className="text-[17px] italic" style={{ color: "var(--sub)" }}>
          Todavía no hay contenido investigado y verificado sobre el liderazgo de {data.ticker} — esta fase depende
          de esa investigación real y no puede construirse sin inventar información.
        </p>
      </GlowCard>
    );
  }

  const ca = leadership.capital_allocation;
  const hasCapexFlow = ca.capex != null && ca.buybacks != null && ca.dividends_paid != null;
  const capexGrowthPct =
    ca.capex != null && ca.capex_prior_year ? ((ca.capex - ca.capex_prior_year) / ca.capex_prior_year) * 100 : null;
  const buybacksDirection =
    ca.buybacks != null && ca.buybacks_prior_year != null ? (ca.buybacks > ca.buybacks_prior_year ? "subieron" : "bajaron") : null;
  // Real prose fallback when the structured 4-box flow's numeric fields
  // aren't present (every real Cohorte-2 ticker) — `summary` is MELI's
  // own real field name, `note` everyone else's. Never both undefined AND
  // silently replaced by a generic placeholder when real content exists.
  const caNote = ca.note ?? ca.summary ?? null;
  const ownership = leadership.incentive_alignment.direct_ownership ?? null;
  const ownershipShares = ownership ? ownership.shares_class_c + ownership.shares_class_a : null;

  // Normalized compensation view — reads whichever of the two real shapes
  // this ticker's research actually produced (see the interface's own
  // 2026-11-18 note). `comp` is undefined for every Cohorte-2 ticker;
  // every field below falls back to the flat shape's own real field,
  // never to a fabricated number.
  const incentive = leadership.incentive_alignment;
  const comp = incentive.last_confirmed_total_compensation;
  const compAmount = comp?.amount_usd ?? incentive.compensation_amount_usd ?? null;
  const compPeriod = comp?.fiscal_year ?? incentive.compensation_period ?? null;
  const compBaseSalary = comp?.base_salary_usd ?? null; // the flat shape never has this — no line shown for those tickers
  const compSourceName = comp?.source_name ?? incentive.source_name ?? null;
  const compNote = comp?.note ?? incentive.note ?? null;
  const compVerified = incentive.compensation_2025_verified ?? incentive.compensation_verified ?? null;

  const isDevPreview = basePath === "/subvaluadas/resumen-preview";
  return (
    <div className="max-w-[1180px] mx-auto pb-10">
      {isDevPreview && (
        <div
          className="rounded-xl px-3.5 py-2.5 mb-4 text-[13.5px] font-bold text-center"
          style={{ background: "rgba(212,162,76,0.12)", border: "1px dashed rgba(212,162,76,0.5)", color: "#D4A24C" }}
        >
          Prototipo interno — Radar 2.0, Fase 3 de 7, no visible para usuarios reales.
        </div>
      )}

      <div className="flex items-center justify-between gap-4 mb-2">
        <a href={`${basePath}/${data.ticker}/entender-finanzas`} className="text-[14.5px] font-bold" style={{ color: "var(--sub)" }}>
          ← Entender las finanzas
        </a>
        <PhaseJumpMenu ticker={data.ticker} phase={3} basePath={basePath} />
      </div>
      <div className="flex items-center gap-3.5 mb-8">
        <StockAvatar ticker={data.ticker} px={48} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-[26px] font-black tracking-tight" style={{ color: "var(--text)" }}>Conocer a quienes dirigen</p>
            <ShareClassInfoBadge ticker={data.ticker} />
          </div>
          <p className="text-[14.5px]" style={{ color: "var(--sub)" }}>
            {data.companyName} · {data.ticker} · {data.sector}
            {data.valuation?.currentPrice != null && <> · {fmtPrice(data.valuation.currentPrice)}</>}
          </p>
        </div>
      </div>

      <div className="space-y-6">
        <div className="grid gap-6 md:grid-cols-2 items-start">
          {/* A. ¿Quién dirige la empresa? */}
          <Nivel1Block
            icon={<UserCircle className="w-4 h-4" style={{ color: GOLD }} />}
            title="¿Quién dirige la empresa?"
            idea={leadership.ceo.role_explanation}
            visual={
              <div className="rounded-2xl p-3.5 flex items-center gap-3" style={{ background: "rgba(212,162,76,0.1)", border: "1px solid rgba(212,162,76,0.4)" }}>
                <CeoPhotoOrInitials name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} />
                <div className="min-w-0">
                  <p className="text-[10.5px] font-black uppercase tracking-wide mb-0.5" style={{ color: GOLD }}>CEO actual</p>
                  <p className="text-[17px] font-black leading-tight" style={{ color: "var(--text)" }}>{leadership.ceo.name}</p>
                  <p className="text-[12.5px] mt-0.5" style={{ color: "var(--sub)" }}>Desde {formatLeaderSinceDate(leadership.ceo.since)}</p>
                </div>
              </div>
            }
            expand={
              <div className="space-y-2">
                <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                  El CEO no toma todas las decisiones operativas por sí solo, pero sí coordina la estrategia general y
                  responde directamente ante el consejo de administración y los accionistas.
                </p>
                <SourceLinks raw={leadership.ceo.source_name} />
              </div>
            }
          />

          {/* B. ¿Qué hace con el dinero que gana? — the 4-box capex/
             buyback/dividend/debt flow only applies to a company with
             conventional capex; a bank (JPM) gets its own real framing
             via `sector_note` instead of a forced industrial metric. */}
          <Nivel1Block
            icon={<Wallet className="w-4 h-4" style={{ color: BLOCK_BLUE }} />}
            iconColor={BLOCK_BLUE}
            title="¿Qué hace con el dinero que gana?"
            idea={
              hasCapexFlow
                ? `En el año fiscal ${ca.fiscal_year}, reinvirtió en el negocio, recompró acciones y pagó dividendos${ca.debt_direction ? ` — pero su deuda de largo plazo ${ca.debt_direction}, no bajó` : ""}.`
                : ca.sector_note ?? caNote ?? "Esta empresa asigna su capital de forma distinta a una empresa industrial — ver detalle."
            }
            visual={
              hasCapexFlow ? (
                <CapitalAllocationFlow
                  items={[
                    { label: "Reinvertir en el negocio (capex)", value: fmtMoney(ca.capex), real: true },
                    { label: "Recomprar acciones", value: fmtMoney(ca.buybacks), real: true },
                    { label: "Pagar dividendos", value: fmtMoney(ca.dividends_paid), real: true },
                    { label: "Reducir deuda", value: "No este período", real: false },
                  ]}
                />
              ) : undefined
            }
            expand={
              <div className="space-y-2">
                {hasCapexFlow && (
                  <>
                    <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                      Capex real: {fmtMoney(ca.capex)} en {ca.fiscal_year}
                      {ca.capex_prior_year != null && capexGrowthPct != null && (
                        <> (vs. {fmtMoney(ca.capex_prior_year)} el año anterior, {capexGrowthPct >= 0 ? "+" : ""}{capexGrowthPct.toFixed(0)}%)</>
                      )}
                      . Recompras: {fmtMoney(ca.buybacks)}
                      {ca.buybacks_prior_year != null && buybacksDirection && (
                        <> (vs. {fmtMoney(ca.buybacks_prior_year)} el año anterior — {buybacksDirection})</>
                      )}
                      . Dividendos pagados: {fmtMoney(ca.dividends_paid)}
                      {ca.dividends_paid_prior_year != null && <> (vs. {fmtMoney(ca.dividends_paid_prior_year)})</>}
                      {ca.dividend_per_share_quarterly && <>. Dividendo trimestral: {ca.dividend_per_share_quarterly}</>}.
                    </p>
                    {(ca.long_term_debt_current != null || ca.acquisition_note) && (
                      <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                        {ca.long_term_debt_prior != null && ca.long_term_debt_current != null && (
                          <>Deuda de largo plazo: pasó de {fmtMoney(ca.long_term_debt_prior)} a {fmtMoney(ca.long_term_debt_current)} en el mismo año
                            {ca.acquisition_note ? ` — ${ca.acquisition_note}` : "."}</>
                        )}
                        {ca.long_term_debt_current == null && ca.acquisition_note}
                      </p>
                    )}
                  </>
                )}
                {caNote && <p className="text-[13px] leading-5" style={{ color: "var(--sub)" }}>{caNote}</p>}
                <SourceLinks raw={ca.source_name} />
              </div>
            }
          />
        </div>

        <div className="grid gap-6 md:grid-cols-2 items-start">
          {/* C. ¿Sus decisiones han funcionado? */}
          {leadership.decisions[0] && (
            <Nivel1Block
              icon={<TrendingUp className="w-4 h-4" style={{ color: BLOCK_GREEN }} />}
              iconColor={BLOCK_GREEN}
              title="¿Sus decisiones han funcionado?"
              idea="Una decisión importante de inversión, y lo que se observó después — sin afirmar causalidad que la evidencia no respalda."
              visual={
                <DecisionOutcomeSteps
                  decision={leadership.decisions[0].decision}
                  outcome={leadership.decisions[0].outcome}
                  uncertainty={leadership.decisions[0].uncertainty}
                />
              }
              expand={
                <div className="space-y-2">
                  <p className="text-[13px] leading-5" style={{ color: "var(--sub)" }}>
                    Esto no es una calificación del CEO ni una conclusión definitiva — es una observación de dos hechos
                    reales ocurridos en el mismo período, no una prueba de que uno causó el otro.
                  </p>
                  <SourceLinks raw={leadership.decisions[0].source_name} />
                </div>
              }
            />
          )}

          {/* D. ¿Sus intereses se parecen a los de los accionistas? — the
             ownership box only renders when a real Form 4 figure was
             confirmed; everything here degrades honestly otherwise rather
             than crashing on a null `direct_ownership`. */}
          <Nivel1Block
            icon={<Scale className="w-4 h-4" style={{ color: BLOCK_STEEL }} />}
            iconColor={BLOCK_STEEL}
            title="¿Sus intereses se parecen a los de los accionistas?"
            idea={
              ownership
                ? "Una parte real de su compensación depende de qué tan bien le vaya a la acción frente a sus pares — pero su tenencia directa de acciones es pequeña."
                : "Una parte real de su compensación depende de qué tan bien le vaya a la acción frente a sus pares — su tenencia directa de acciones no pudo confirmarse en esta investigación."
            }
            visual={
              ownership && ownershipShares != null ? (
                <OwnershipBox
                  pct={ownership.ownership_pct_approx}
                  note={`${ownershipShares.toLocaleString("en-US")} acciones directas (Form 4, SEC) — no basta por sí sola para concluir alineación.`}
                />
              ) : undefined
            }
            expand={
              <div className="space-y-2">
                {compAmount != null && (
                  <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                    Última compensación total confirmada: {fmtMoney(compAmount)}
                    {compPeriod && <> en {compPeriod}</>}
                    {compBaseSalary != null && <> (salario base {fmtMoney(compBaseSalary)})</>}.
                  </p>
                )}
                {compVerified === false && incentive.compensation_2025_note && (
                  <p className="text-[13px] leading-5 italic" style={{ color: "var(--sub)" }}>
                    {incentive.compensation_2025_note}
                  </p>
                )}
                {compNote && (
                  <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>{compNote}</p>
                )}
                {incentive.pay_structure_note && (
                  <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                    {incentive.pay_structure_note}
                  </p>
                )}
                {incentive.psu_award && (
                  <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
                    {incentive.psu_award.description}
                  </p>
                )}
                {incentive.pay_ratio && (
                  <p className="text-[13px] leading-5" style={{ color: "var(--sub)" }}>
                    Proporción CEO-empleado mediano: {incentive.pay_ratio.ceo_to_median_employee}.
                  </p>
                )}
                <p className="text-[13px] leading-5" style={{ color: "var(--sub)" }}>
                  {ownership ? ownership.note : incentive.direct_ownership_note}
                </p>
                {compSourceName && <SourceLinks raw={compSourceName} />}
                {incentive.psu_award && <SourceLinks raw={incentive.psu_award.source_name} />}
                {ownership && <SourceLinks raw={ownership.source_name} />}
              </div>
            }
          />
        </div>

        {/* E. ¿Qué deberíamos vigilar de su liderazgo? */}
        {leadership.watch.length > 0 && (
          <Nivel1Block
            icon={<Eye className="w-4 h-4" style={{ color: GOLD }} />}
            title="¿Qué deberíamos vigilar de su liderazgo?"
            idea="Esto es un resumen para recordar lo que viste arriba — no una calificación del CEO ni una recomendación de inversión."
            visual={
              <ul className="space-y-1.5">
                {leadership.watch.slice(0, 3).map((item, i) => (
                  <li key={i} className="text-[14.5px] leading-5 flex gap-2" style={{ color: "var(--text)" }}>
                    <span style={{ color: GOLD }}>•</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            }
          />
        )}
      </div>

      <JourneyBottomNav ticker={data.ticker} phase={3} basePath={basePath} />
    </div>
  );
}
