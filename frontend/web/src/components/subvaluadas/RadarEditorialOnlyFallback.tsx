"use client";

// P0 availability fallback for the 6 purely-editorial Radar phases
// (Resumen, Entender el negocio, Conocer liderazgo, Entender la industria,
// Riesgos a vigilar, Construir tesis). Diego, 2026-11-30 (Etapa B): "Si
// falla el diagnóstico financiero, el contenido editorial debe seguir
// apareciendo normalmente. No dejes que un error financiero bloquee la
// pantalla completa."
//
// Before this fix, every one of those 6 pages required the financial-
// diagnostic call (`data`) to succeed before rendering ANYTHING — if that
// call rejected (network/5xx, not just a degraded-but-successful response),
// the page showed only a bare red error line, even when the editorial
// content fetch (a separate, independent call) had already succeeded. These
// phases are fundamentally about the editorial narrative, not the valuation
// numbers, so that coupling was wrong for them (unlike `entender-finanzas`/
// `entender-valuacion`, which genuinely need the financial data and are
// deliberately NOT touched by this fix).
//
// Deliberately lighter-weight than the full phase components
// (EntenderNegocioPreview, ConocerLiderazgoPreview, etc.) — those all
// require `data: FullCompanyDiagnosticData` as a REQUIRED prop (not
// optional), precisely because they render real valuation context
// alongside the editorial narrative. This fallback renders ONLY what's
// actually available (editorial/leadership/industry, each independently
// optional) with the same honest-degradation tone as DegradedTickerCard —
// never fabricated, never a placeholder standing in for real content.

import { GlowCard, IconSquare, Eyebrow } from "@/components/subvaluadas/radarUi";
import { _RISK_CATEGORY_LABEL, TabNav, type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { hasQualitativeSummaryValue, flattenQualitativeText, type QualitativeSummaryValue } from "@/lib/radarParagraphFormat";

export function hasEditorialContent(editorial: QualitativeContentDraft | null | undefined): boolean {
  if (!editorial) return false;
  return !!(
    hasQualitativeSummaryValue(editorial.business_model_summary) ||
    hasQualitativeSummaryValue(editorial.sells_summary) ||
    hasQualitativeSummaryValue(editorial.customers_summary) ||
    hasQualitativeSummaryValue(editorial.moat_summary) ||
    (editorial.moat?.length ?? 0) > 0 ||
    (editorial.risks?.length ?? 0) > 0
  );
}

// This lightweight fallback shows the real prose flattened (headings
// dropped) rather than ParagraphText's richer per-section treatment —
// it's a minimal "something went wrong elsewhere, here's what we still
// have" card, not one of the 6 real phase pages.
function TextSection({ label, text }: { label: string; text?: QualitativeSummaryValue }) {
  const flat = flattenQualitativeText(text);
  if (!flat) return null;
  return (
    <div className="mb-4 last:mb-0">
      <Eyebrow>{label}</Eyebrow>
      <p className="text-[13.5px] leading-6" style={{ color: "var(--text)" }}>{flat}</p>
    </div>
  );
}

// Leadership/industry content is deeply structured (see ConocerLiderazgoPreview/
// EntenderIndustriaPreview's own local, unexported interfaces) — read
// defensively here rather than importing those private shapes; this
// fallback only ever shows the handful of fields that are safe to read
// generically, never the full visual treatment those real phase components
// give it.
type LooseRecord = Record<string, unknown>;
function asRecord(value: unknown): LooseRecord | null {
  return value && typeof value === "object" ? (value as LooseRecord) : null;
}

export function RadarEditorialOnlyFallback({
  ticker,
  diagnosticErrorNote,
  editorial,
  leadership,
  industry,
  active,
  basePath,
}: {
  ticker: string;
  // Diego, 2026-12-29 (reliability/architecture report): optional — when
  // the financial diagnostic simply hasn't resolved YET (not failed),
  // callers pass nothing here so this renders a neutral "loading" note
  // instead of the red failure banner below. "Las métricas financieras
  // que no estén disponibles deben quedar en un estado de ausencia de
  // datos, no convertirse en un error general" — a still-pending fetch
  // is not a failure and must not look like one.
  diagnosticErrorNote?: string;
  editorial?: QualitativeContentDraft | null;
  leadership?: unknown;
  industry?: unknown;
  // 2026-12-05 (Nuvos Radar cross-browser resilience P0 — "ninguna fase
  // debe depender de que otra haya cargado correctamente"): optional so
  // every existing call site keeps compiling unchanged, but every real
  // production caller now passes both — without them a failed financial
  // diagnostic on THIS phase stranded the user with no way to reach the
  // other 6 phases, even though each fetches its own data independently
  // and would very likely have worked. See TabNav's own doc comment for
  // why it's rendered here unconditionally once `active` is given.
  active?: Parameters<typeof TabNav>[0]["active"];
  basePath?: string;
}) {
  const ceo = asRecord(asRecord(leadership)?.ceo);
  const competitors = Array.isArray(asRecord(industry)?.competitors)
    ? (asRecord(industry)!.competitors as LooseRecord[])
    : [];

  return (
    <div className="max-w-[640px] mx-auto">
      {active && (
        <div className="mb-4">
          <TabNav active={active} ticker={ticker} basePath={basePath} />
        </div>
      )}
      <div className="flex items-center gap-3 mb-4">
        <IconSquare size={44}><span className="text-base font-black" style={{ color: "var(--text)" }}>{ticker.slice(0, 2)}</span></IconSquare>
        <p className="text-lg font-black tracking-tight" style={{ color: "var(--text)" }}>{ticker}</p>
      </div>

      {/* Non-blocking, secondary — the financial side failed (or is still
          loading), but it never replaces the editorial content below. A
          genuine failure gets the red note; a merely-pending fetch gets a
          neutral one — never presented as an error. */}
      {diagnosticErrorNote ? (
        <div className="rounded-2xl px-3.5 py-2.5 mb-4 text-[12px]" style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)", color: "var(--sub)" }}>
          {diagnosticErrorNote} Esto no afecta el contenido editorial a continuación.
        </div>
      ) : (
        <div className="rounded-2xl px-3.5 py-2.5 mb-4 text-[12px]" style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--muted)" }}>
          Cargando el diagnóstico financiero de {ticker}… el contenido editorial ya está disponible.
        </div>
      )}

      {editorial && (
        <GlowCard className="mb-4">
          <TextSection label="Modelo de negocio" text={editorial.business_model_summary} />
          <TextSection label="Qué vende" text={editorial.sells_summary} />
          <TextSection label="Clientes" text={editorial.customers_summary} />
          <TextSection label="Ventaja competitiva" text={editorial.moat_summary} />
        </GlowCard>
      )}

      {editorial && editorial.risks.length > 0 && (
        <GlowCard className="mb-4">
          <Eyebrow>Riesgos a vigilar</Eyebrow>
          <div className="space-y-3">
            {editorial.risks.map((risk, i) => (
              <div key={i}>
                <p className="text-[12px] font-bold" style={{ color: "var(--sub)" }}>
                  {_RISK_CATEGORY_LABEL[risk.category] ?? risk.category}
                </p>
                <p className="text-[13px] leading-5" style={{ color: "var(--text)" }}>{risk.explanation}</p>
              </div>
            ))}
          </div>
        </GlowCard>
      )}

      {ceo?.name != null && (
        <GlowCard className="mb-4">
          <Eyebrow>Liderazgo</Eyebrow>
          <p className="text-[14px] font-bold" style={{ color: "var(--text)" }}>{String(ceo.name)}</p>
          {ceo.role_explanation != null && (
            <p className="text-[13px] leading-5 mt-1" style={{ color: "var(--sub)" }}>{String(ceo.role_explanation)}</p>
          )}
        </GlowCard>
      )}

      {competitors.length > 0 && (
        <GlowCard className="mb-4">
          <Eyebrow>Industria y competencia</Eyebrow>
          <div className="space-y-2.5">
            {competitors.map((c, i) => (
              <p key={i} className="text-[13px] leading-5" style={{ color: "var(--text)" }}>
                <span className="font-bold">{String(c.segment ?? "")}: </span>
                {Array.isArray(c.rivals) ? c.rivals.join(", ") : ""}
              </p>
            ))}
          </div>
        </GlowCard>
      )}

      {!editorial && !ceo?.name && competitors.length === 0 && (
        <p className="text-center text-[12.5px]" style={{ color: "var(--sub)" }}>
          Todavía no hay contenido disponible para mostrar en este momento.
        </p>
      )}
    </div>
  );
}
