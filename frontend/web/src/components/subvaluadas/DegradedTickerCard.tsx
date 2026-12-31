"use client";

// Honest fallback for the two degraded CompanyDiagnosticData states
// (`dataAvailability === "valuation_only" | "unavailable"`) — Diego,
// 2026-11-12: "si una empresa no tiene editorial publicado, debe conservar
// una ficha financiera útil con un estado editorial claro" and "nunca
// conviertas una valoración bajo revisión en una valoración válida por
// ausencia de datos o errores de frontend". This card NEVER infers
// `valid` from the mere presence of a number — it reads `validationStatus`
// exactly as the API sends it and renders accordingly. "valuation_only"
// still has a real, previously-persisted intrinsic value (shown, with its
// real `valuationAsOf` date, never fabricated); "unavailable" has no
// valuation at all and says so plainly, never a placeholder number.

import { useTranslation } from "react-i18next";
import { GlowCard, IconSquare, RaisedTile, FinancialTrendsFreshnessNote } from "@/components/subvaluadas/radarUi";
import { TabNav } from "@/components/subvaluadas/ResumenPreview";
import { RevenueBars } from "@/components/subvaluadas/EntenderNegocioPreview";
import { ExplainableValue } from "@/components/ui/ExplainableValue";
import { fmtPrice } from "@/lib/types/stock";
import type { CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";

// 2026-12-09 Fase 2 (selective-recovery UI, Diego: "la información
// recuperada debe mejorar la pantalla, no hacerla parecer una valoración
// completa"). Exactly the 4 fields `rebuild_diagnostic_snapshot_fields_
// only` (backend, company_valuation_service.py) is allowed to write —
// this component reads them the SAME way the backend writes them: never
// a 5th field, never score/valuation/badges. Each one was independently
// verified (see that function's own SELECTIVE_RECOVERY_SAFE_FIELDS
// comment) to carry no score, multiple, or valuation conclusion — a
// pre-formatted financial fact about the business itself, nothing else.
function RecoveredFinancialFacts({ data }: { data: CompanyDiagnosticData }) {
  const { t } = useTranslation();
  const financialHealth = data.financialHealth;
  const revenueBreakdown = data.revenueBreakdown;
  const financialTrends = data.financialTrends;

  const trustRows: { explKey: string; value: string }[] = financialHealth
    ? [
        { explKey: "longTermDebt", value: financialHealth.longTermDebt },
        { explKey: "netCash", value: financialHealth.netCash },
        { explKey: "roic", value: financialHealth.roic },
        { explKey: "operatingMargin", value: financialHealth.operatingMargin },
        { explKey: "netMargin", value: financialHealth.netMargin },
        { explKey: "operatingCashFlow", value: financialHealth.operatingCashFlow },
      ].filter((row) => row.value != null && row.value !== "")
    : [];

  const hasRevenue = Array.isArray(revenueBreakdown) && revenueBreakdown.length > 0;
  const hasFinancialHealth = trustRows.length > 0;
  // financialTrends on its own (with no health/revenue alongside it) is
  // just a freshness stamp with nothing to attach it to — never shown by
  // itself, consistent with "sin tarjetas vacías ni información
  // duplicada" (ResumenPreview/EntenderFinanzasPreview already own the
  // real trends chart; this card's only job is the 4-field safe recovery).
  const hasAnything = hasRevenue || hasFinancialHealth;
  if (!hasAnything) return null;

  return (
    <div className="mt-5 space-y-4">
      <p className="text-[11px] font-black uppercase tracking-wide" style={{ color: "var(--sub)" }}>
        {t("companyDiagnostic.degraded.recoveredFactsTitle", "Información financiera disponible")}
      </p>
      <p className="text-[12px] leading-5" style={{ color: "var(--muted)" }}>
        {t(
          "companyDiagnostic.degraded.recoveredFactsNote",
          "Datos reales reportados por la empresa. No incluyen un puntaje, un valor justo ni una conclusión de inversión — eso sigue sin estar disponible."
        )}
      </p>

      {hasFinancialHealth && (
        <div className="grid grid-cols-2 gap-2.5">
          {trustRows.map((row) => (
            <RaisedTile key={row.explKey} tint="#6366F1">
              <ExplainableValue
                label={t(`companyDiagnostic.explanations.${row.explKey}.title`)}
                content={{ summary: t(`companyDiagnostic.explanations.${row.explKey}.body`) }}
              >
                <span className="block text-[10.5px] font-black uppercase tracking-[0.4px] truncate" style={{ color: "var(--muted)" }}>
                  {t(`companyDiagnostic.pillars.trust.${row.explKey}`)}
                </span>
              </ExplainableValue>
              <p className="text-[17px] font-black tabular-nums mt-2 tracking-tight" style={{ color: "var(--text)" }}>{row.value}</p>
              {row.explKey === "roic" && data.roicAdjustedForBuybacks && (
                <p className="text-[10px] leading-[14px] mt-1.5" style={{ color: "var(--muted)" }}>
                  {t(
                    "companyDiagnostic.pillars.trust.roicAdjustedNote",
                    "Ajustado: las recompras de acciones comprimieron el patrimonio contable, así que se usó capital invertido operativo."
                  )}
                </p>
              )}
            </RaisedTile>
          ))}
        </div>
      )}

      {hasRevenue && (
        <div>
          <p className="text-[12.5px] font-bold mb-2" style={{ color: "var(--text)" }}>
            {t("companyDiagnostic.degraded.revenueBreakdownTitle", "Fuentes de ingreso")}
          </p>
          <RevenueBars rows={revenueBreakdown!} />
        </div>
      )}

      {financialTrends && (hasRevenue || hasFinancialHealth) && (
        <FinancialTrendsFreshnessNote period={financialTrends._earningsPeriodAsOf} />
      )}
    </div>
  );
}

export function DegradedTickerCard({
  data, ticker, active, basePath,
}: {
  data: CompanyDiagnosticData;
  ticker: string;
  // 2026-12-06 (Nuvos Radar cross-browser resilience P0 re-validation):
  // same fix, same reasoning as RadarEditorialOnlyFallback's own `active`/
  // `basePath` — this is the ONLY fallback entender-finanzas/entender-
  // valuacion ever render (by design, they have no editorial-only
  // fallback — see radarFinancialPhases.test.tsx's docstring), so without
  // this those 2 phases had NO way back to the other 6 when their own
  // diagnostic came back degraded. Optional so any caller not yet updated
  // keeps compiling; every real production caller now passes both.
  active?: Parameters<typeof TabNav>[0]["active"];
  basePath?: string;
}) {
  const hasPartialValuation = data.dataAvailability === "valuation_only" && data.valuation != null;
  const status = data.valuation?.validationStatus;

  return (
    <div className="max-w-[640px] mx-auto">
      {active && (
        <div className="mb-4">
          <TabNav active={active} ticker={ticker} basePath={basePath} />
        </div>
      )}
      <div className="flex items-center gap-3 mb-5">
        <IconSquare size={48}><span className="text-lg font-black" style={{ color: "var(--text)" }}>{ticker.slice(0, 2)}</span></IconSquare>
        <div className="min-w-0">
          <p className="text-xl font-black tracking-tight truncate" style={{ color: "var(--text)" }}>{data.companyName || ticker}</p>
          <p className="text-[12.5px]" style={{ color: "var(--sub)" }}>{ticker}{data.sector ? ` · ${data.sector}` : ""}</p>
        </div>
      </div>

      <GlowCard>
        {hasPartialValuation ? (
          <>
            <p className="text-[13px] font-black uppercase tracking-wide mb-2" style={{ color: "var(--sub)" }}>
              {status === "under_review" ? "Valoración en revisión" : "Última valoración persistida"}
            </p>
            <p className="text-[12.5px] leading-5 mb-3" style={{ color: "var(--sub)" }}>
              No pudimos reconstruir una ficha completa en este momento (proveedores de datos no disponibles o reconstrucción pendiente),
              pero conservamos el último valor intrínseco calculado para esta empresa.
              {status === "under_review" && " Este número es real y trazable, pero todavía no debe leerse como una conclusión validada."}
            </p>
            <div className="flex items-baseline justify-between pt-3" style={{ borderTop: "1px solid var(--border)" }}>
              <span className="text-[11px]" style={{ color: "var(--sub)" }}>Valor estimado (escenario base)</span>
              <span className="text-[18px] font-black tabular-nums" style={{ color: "var(--text)" }}>
                {data.valuation?.baseFairValue != null ? fmtPrice(data.valuation.baseFairValue) : "No disponible"}
              </span>
            </div>
            <p className="text-[10px] mt-2" style={{ color: "var(--sub)" }}>
              {data.valuationAsOf
                ? `Calculado el ${data.valuationAsOf} — no es necesariamente la valoración más reciente posible.`
                : "Fecha de cálculo no disponible en este momento."}
            </p>
          </>
        ) : (
          <>
            <p className="text-[13px] font-black uppercase tracking-wide mb-2" style={{ color: "var(--sub)" }}>Sin valoración disponible</p>
            <p className="text-[12.5px] leading-5" style={{ color: "var(--sub)" }}>
              Todavía no tenemos una valoración calculada para {data.companyName || ticker}. No se trata de un error —
              simplemente no existe un cálculo previo que mostrar en este momento.
            </p>
            <RecoveredFinancialFacts data={data} />
          </>
        )}
      </GlowCard>

      <p className="text-[10.5px] text-center mt-4" style={{ color: "var(--sub)" }}>
        Contenido editorial (modelo de negocio, ventajas, riesgos) no disponible sin una ficha financiera completa.
      </p>
    </div>
  );
}
