"use client";

// Nuvos Plus — ETF X-Ray (2026-12-30, Diego: "que se hable SOLO de ETFs",
// y que viva dentro de Explorar ETFs, no en Distribución). Reutiliza por
// completo la vista de Distribución de Portafolio — mismos sub-componentes
// (PositionsView/SectorsView/GeographyView, distribution/shared.tsx), mismo
// lenguaje visual, mismas claves i18n "portfolio.distribution.*" — pero el
// backend (GET /api/portfolio-exposure/etf-xray/{id}) filtra de entrada
// solo las posiciones con asset_class == "etf"; las acciones del usuario
// nunca entran a este cálculo, nunca aparecen en esta pantalla.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Loader2, AlertTriangle, ArrowLeft, Layers, PieChart, Globe2, Sparkles, Plus } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { GlowCard, IconSquare } from "@/components/subvaluadas/radarUi";
import { fmtMoney, fmtPct, ACCENT, DistributionRow } from "@/components/portfolio/distribution/shared";
import PositionsView from "@/components/portfolio/distribution/PositionsView";
import SectorsView from "@/components/portfolio/distribution/SectorsView";
import GeographyView from "@/components/portfolio/distribution/GeographyView";
import { portfolioExposureApi } from "@/lib/api";

type Position = {
  ticker: string; name: string | null; asset_class: "equity" | "etf" | "unknown";
  shares: number; avg_price: number; cost_basis: number;
  market_value: number | null; verifiable: boolean; unverifiable_reason: string | null;
  quote_currency: string | null; sector: string | null; country: string | null;
  weight_pct: number | null;
};
type SectorRow = { sector: string; value: number; pct_of_verified_total: number | null };
type CountryRow = { country: string; value: number; pct_of_asset_class_value: number | null; asset_class_total_value: number; methodology: "equity_domicile" | "etf_underlying" };
type ExposureResponse = {
  portfolio_id: string; portfolio_name: string | null; currency: string; has_other_assets: boolean;
  valuation: {
    total_value_verified: number | null; total_cost_basis_all_positions: number;
    position_count: number; verified_position_count: number; unverifiable_position_count: number;
    valuation_coverage_pct: number | null;
  };
  positions: Position[];
  sector_exposure: { by_sector: SectorRow[]; coverage_pct: number | null; unclassified_value: number; non_equity_style_value: number; eligible_for_sector_value: number };
  geographic_exposure: { by_country: CountryRow[]; equity_domicile_coverage_pct: number | null; etf_underlying_coverage_pct: number | null; etf_non_applicable_value: number; note_es: string };
  concentration: { top_positions: { ticker: string; name: string | null; weight_pct: number }[]; largest_single_position_pct: number | null };
  insights: { category: string; text: string; supporting_data: Record<string, unknown> }[];
  unverifiable_positions: { ticker: string; reason: string | null }[];
};
type Delta = { sector?: string; country?: string; pct_before: number | null; pct_after: number | null; delta_pct_points: number | null; comparable: boolean };
type SimResult = {
  amount: number; hypothetical_ticker: string;
  before: { valuation: ExposureResponse["valuation"] };
  after: { valuation: ExposureResponse["valuation"] };
  sector_deltas: Delta[]; country_deltas: Delta[];
};

type Dimension = "posiciones" | "sectores" | "geografia";

export default function EtfXRayPage() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const lang: "es" | "en" = i18n.language?.startsWith("en") ? "en" : "es";
  const na = t("common.notAvailable", { defaultValue: "No disponible" });

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<ExposureResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimension, setDimension] = useState<Dimension>("posiciones");

  const [simTicker, setSimTicker] = useState("");
  const [simAmount, setSimAmount] = useState("1000");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<SimResult | null>(null);

  function loadData() {
    let alive = true;
    setLoading(true);
    setError(null);
    portfolioExposureApi.getEtfOnly()
      .then((res) => { if (alive) setData(res.data); })
      .catch(() => { if (alive) setError(t("etf.xray.loadError", { defaultValue: "No pudimos cargar la radiografía de tus ETFs." })); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }

  useEffect(() => {
    // getWithRetry already retries HTTP-level transient failures — this
    // just owns the initial load so the same function can be re-run from
    // the "Reintentar" button below without ever resetting any other state.
    return loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runSimulation() {
    const ticker = simTicker.trim().toUpperCase();
    const amount = Number(simAmount);
    if (!ticker || !Number.isFinite(amount) || amount <= 0) return;
    setSimLoading(true);
    setSimError(null);
    setSimResult(null);
    try {
      const res = await portfolioExposureApi.simulateEtfAddition("default", ticker, amount);
      setSimResult(res.data);
    } catch (e: any) {
      setSimError(e?.response?.data?.detail || t("etf.xray.simError", { defaultValue: "No pudimos simular esta adición." }));
    } finally {
      setSimLoading(false);
    }
  }

  const isEmpty = !loading && !error && data && data.valuation.position_count === 0;

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <div className="max-w-3xl mx-auto px-4 py-6">
            <button onClick={() => router.push("/etf")} className="flex items-center gap-1.5 text-[12px] mb-4" style={{ color: "var(--muted)" }}>
              <ArrowLeft className="w-3.5 h-3.5" /> {t("etf.explorer.title")}
            </button>

            <h1 className="text-2xl font-black mb-1" style={{ color: "var(--text)" }}>{t("etf.xray.title", { defaultValue: "Radiografía de tus ETFs" })}</h1>
            <p className="text-[13px] mb-6" style={{ color: "var(--sub)" }}>
              {t("etf.xray.subtitle", { defaultValue: "Solo tus ETFs: exposición sectorial y geográfica, concentración, y qué pasaría si agregas otro ETF de otro sector o índice." })}
            </p>

            {loading && (
              <div className="flex items-center gap-2" style={{ color: "var(--sub)" }}>
                <Loader2 className="w-4 h-4 animate-spin" /> {t("portfolio.distribution.loading")}
              </div>
            )}

            {error && (
              <GlowCard tint="#F87171">
                <p className="flex items-center gap-2 mb-2" style={{ color: "#F87171" }}><AlertTriangle className="w-4 h-4" /> {error}</p>
                <button onClick={loadData} className="text-[12px] font-bold underline" style={{ color: "#F87171" }}>
                  {t("plus.simulator.retry")}
                </button>
              </GlowCard>
            )}

            {isEmpty && (
              <GlowCard tint={ACCENT}>
                <p style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>
                  {data?.has_other_assets
                    ? t("etf.xray.emptyHasOtherAssets", { defaultValue: "Tu portafolio tiene posiciones, pero ningún ETF todavía — esta radiografía solo cubre ETFs." })
                    : t("etf.xray.emptyNoPortfolio", { defaultValue: "Todavía no tienes ETFs en tu portafolio." })}
                </p>
                <button onClick={() => router.push("/portfolio")} className="mt-3 font-bold text-[13px]" style={{ color: ACCENT }}>
                  {t("etf.xray.goToPortfolio", { defaultValue: "Ir a tu Portafolio →" })}
                </button>
              </GlowCard>
            )}

            {data && !isEmpty && (
              <>
                <GlowCard tint={ACCENT} strong>
                  <div className="flex items-baseline justify-between gap-3 flex-wrap">
                    <p className="font-black tracking-tight" style={{ color: "var(--text)", fontSize: "var(--fs-display)" }}>
                      {fmtMoney(data.valuation.total_value_verified, data.currency, na)}
                    </p>
                    <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
                      {t("portfolio.distribution.summary.positionsCount", { count: data.valuation.position_count })}
                    </p>
                  </div>
                  {data.has_other_assets && (
                    <p className="mt-2" style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>
                      {t("etf.xray.scopeNote", { defaultValue: "Solo se muestran tus ETFs — tus acciones individuales no entran en estos cálculos." })}
                    </p>
                  )}
                </GlowCard>

                <div className="flex gap-2 my-5 overflow-x-auto" role="tablist">
                  {([
                    { key: "posiciones", label: t("portfolio.distribution.dimensionSelector.positions"), Icon: Layers },
                    { key: "sectores", label: t("portfolio.distribution.dimensionSelector.sectors"), Icon: PieChart },
                    { key: "geografia", label: t("portfolio.distribution.dimensionSelector.geography"), Icon: Globe2 },
                  ] as const).map((o) => (
                    <button
                      key={o.key}
                      role="tab"
                      aria-selected={dimension === o.key}
                      onClick={() => setDimension(o.key)}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-bold whitespace-nowrap"
                      style={{ background: dimension === o.key ? ACCENT : "var(--raised)", color: dimension === o.key ? "#04140c" : "var(--sub)", fontSize: "var(--fs-body-sm)" }}
                    >
                      <o.Icon className="w-3.5 h-3.5" /> {o.label}
                    </button>
                  ))}
                </div>

                {dimension === "posiciones" && (
                  <PositionsView
                    positions={data.positions}
                    topPositions={data.concentration.top_positions}
                    largestPct={data.concentration.largest_single_position_pct}
                    totalValue={data.valuation.total_value_verified}
                    positionCount={data.valuation.position_count}
                    currency={data.currency}
                    na={na}
                    t={t}
                  />
                )}
                {dimension === "sectores" && (
                  <SectorsView
                    bySector={data.sector_exposure.by_sector}
                    coveragePct={data.sector_exposure.coverage_pct}
                    positions={data.positions}
                    insights={data.insights}
                    currency={data.currency}
                    na={na}
                    t={t}
                    lang={lang}
                  />
                )}
                {dimension === "geografia" && (
                  <GeographyView
                    byCountry={data.geographic_exposure.by_country}
                    etfCoveragePct={data.geographic_exposure.etf_underlying_coverage_pct}
                    equityCoveragePct={data.geographic_exposure.equity_domicile_coverage_pct}
                    nonApplicableValue={data.geographic_exposure.etf_non_applicable_value}
                    currency={data.currency}
                    na={na}
                    t={t}
                  />
                )}

                {/* "Antes de invertir" — agregar otro ETF, de otro sector o índice */}
                <div className="mt-9">
                  <div className="flex items-center gap-2 mb-1.5">
                    <IconSquare color={ACCENT} size={28}><Sparkles className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                    <h3 className="font-extrabold tracking-tight" style={{ color: "var(--text)", fontSize: "var(--fs-h2)" }}>
                      {t("etf.xray.simTitle", { defaultValue: "¿Qué pasaría si agregas otro ETF?" })}
                    </h3>
                  </div>
                  <p className="mb-4" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
                    {t("etf.xray.simSubtitle", { defaultValue: "Simula sumar un ETF de otro sector, región o índice a tu radiografía actual — solo ETFs, nunca acciones individuales." })}
                  </p>

                  <div className="flex gap-2 flex-wrap mb-3">
                    <input
                      value={simTicker}
                      onChange={(e) => setSimTicker(e.target.value)}
                      placeholder={t("etf.xray.tickerPlaceholder", { defaultValue: "Ticker del ETF (ej. VXUS, QQQ, VEA)" })}
                      className="flex-1 min-w-[180px] rounded-xl px-3 py-2.5 text-[13px]"
                      style={{ background: "var(--raised)", color: "var(--text)", border: "1px solid var(--border)" }}
                    />
                    <input
                      type="number"
                      value={simAmount}
                      onChange={(e) => setSimAmount(e.target.value)}
                      className="w-32 rounded-xl px-3 py-2.5 text-[13px]"
                      style={{ background: "var(--raised)", color: "var(--text)", border: "1px solid var(--border)" }}
                    />
                    <button
                      onClick={runSimulation}
                      disabled={simLoading || !simTicker.trim()}
                      className="flex items-center gap-1.5 rounded-xl px-4 py-2.5 font-bold text-[13px] disabled:opacity-50"
                      style={{ background: ACCENT, color: "#04140c" }}
                    >
                      {simLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                      {t("etf.xray.simRun", { defaultValue: "Simular" })}
                    </button>
                  </div>

                  {simError && <p style={{ color: "#F87171", fontSize: "var(--fs-body-sm)" }}>{simError}</p>}

                  {simResult && (
                    <GlowCard tint={ACCENT}>
                      <p className="font-bold mb-3" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>
                        {t("etf.xray.simResultTitle", { defaultValue: "Con {{ticker}} ({{amount}})", ticker: simResult.hypothetical_ticker, amount: fmtMoney(simResult.amount, data.currency, na) })}
                      </p>
                      <p className="mb-3" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
                        {fmtMoney(simResult.before.valuation.total_value_verified, data.currency, na)} → {fmtMoney(simResult.after.valuation.total_value_verified, data.currency, na)}
                      </p>
                      <p className="font-black uppercase tracking-wide mb-2" style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>
                        {t("etf.xray.sectorDeltaTitle", { defaultValue: "Cambio en sectores" })}
                      </p>
                      <div className="divide-y mb-4" style={{ borderColor: "var(--border)" }}>
                        {simResult.sector_deltas.slice(0, 6).map((d, i) => (
                          <DeltaRow key={i} label={d.sector ?? ""} before={d.pct_before} after={d.pct_after} delta={d.delta_pct_points} na={na} />
                        ))}
                      </div>
                      <p className="font-black uppercase tracking-wide mb-2" style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>
                        {t("etf.xray.countryDeltaTitle", { defaultValue: "Cambio geográfico" })}
                      </p>
                      <div className="divide-y" style={{ borderColor: "var(--border)" }}>
                        {simResult.country_deltas.slice(0, 6).map((d, i) => (
                          <DeltaRow key={i} label={d.country ?? ""} before={d.pct_before} after={d.pct_after} delta={d.delta_pct_points} na={na} />
                        ))}
                      </div>
                    </GlowCard>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function DeltaRow({ label, before, after, delta, na }: { label: string; before: number | null; after: number | null; delta: number | null; na: string }) {
  return (
    <div className="flex items-center justify-between py-2 gap-2">
      <span className="font-semibold truncate" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{label}</span>
      <span className="shrink-0 tabular-nums" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
        {fmtPct(before, na)} → {fmtPct(after, na)}
        {delta !== null && <b style={{ color: "var(--text)", marginLeft: 6 }}>{delta >= 0 ? "+" : ""}{delta.toFixed(1)}pp</b>}
      </span>
    </div>
  );
}
