"use client";

// Nuvos Plus — Portfolio X-Ray (rediseño 2026-12-31, Diego: reemplaza por
// completo la "Radiografía de ETFs" sector/geografía — ahora es un
// diagnóstico cuantitativo: matriz de correlación completa + correlación en
// caídas ("downside correlation") entre los activos REALES del usuario.
//
// REDISEÑO ARQUITECTÓNICO (2026-12-31, tercer incidente en producción):
// antes, TODA la pantalla —incluida la sección "Tu portafolio"— dependía
// de que el análisis cuantitativo de correlación tuviera éxito. Un
// portafolio con pocas posiciones y una reciente mostraba "insufficient_data"
// y el usuario literalmente no podía ver su propio portafolio. Diego:
// "SIEMPRE SIEMPRE SIEMPRE DEBE PODER LEER EL PORTAFOLIO DEL USUARIO".
//
// Ahora la respuesta de GET /api/portfolio-exposure/correlation/{id} separa
// dos capas con disponibilidad independiente:
//   - `positions`/`total_value`/`position_count`: el portafolio real, SIEMPRE
//     presente si el usuario tiene posiciones — nunca depende de historial
//     de precios.
//   - `full_correlation`/`downside_correlation`/`risk`: el análisis
//     cuantitativo, con su propio estado (`status`/`correlation_status`/
//     `risk.status`) — una métrica insuficiente nunca oculta a las demás
//     ni al portafolio.
// El diagnóstico de diversificación se genera en el backend
// (correlation.py::build_diversification_diagnosis) y NUNCA se reimplementa
// aquí (Diego: "no duplicar lógica financiera"). Ver docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición estadística
// exacta de cada métrica.
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Activity, Grid3x3, TrendingDown, ShieldAlert, Info, Loader2, AlertTriangle, FlaskConical, ChevronDown } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import StockAvatar from "@/components/StockAvatar";
import { Suspense, useEffect, useState } from "react";
import { GlowCard, Eyebrow, IconSquare, RaisedTile } from "@/components/subvaluadas/radarUi";
import { usePlusTheme, PLUS_ACCENT } from "@/lib/plusTheme";
import CorrelationHeatmap, { CorrelationLegend } from "@/components/plus/CorrelationHeatmap";
import DownsideCorrelationBars, { type DownsidePair } from "@/components/plus/DownsideCorrelationBars";
import InfoTooltip from "@/components/plus/InfoTooltip";
import CorrelationPairPanel, { type PairInsight } from "@/components/plus/CorrelationPairPanel";
import CorrelationSummary, { type CorrelationSummaryData } from "@/components/plus/CorrelationSummary";
import CorrelationIntelligence, { type ReferenceScaleRow } from "@/components/plus/CorrelationIntelligence";
import { portfolioExposureApi, savedPortfoliosApi } from "@/lib/api";
import PortfolioLabScreen from "@/components/etf/lab/PortfolioLabScreen";

// "MODO HIPOTÉTICO" (Fase 3, 2027-01-01): acento ámbar, deliberadamente
// distinto del verde de Nuvos Plus — nunca debe poder confundirse con un
// dato real del patrimonio del usuario.
const HYPOTHETICAL_ACCENT = "#f59e0b";

type SavedPortfolioSummary = {
  portfolio_key: string;
  name: string;
  allocations: { ticker: string; weight_pct: number }[];
};

type Position = {
  ticker: string;
  name: string | null;
  shares: number | null;
  market_value: number | null;
  weight_pct: number | null;
  verifiable: boolean;
  unverifiable_reason: string | null;
};

type DataCoverage = { first_date: string | null; last_date: string | null; trading_days: number; monthly_returns: number };

type CorrelationResponse = {
  status: "ok" | "insufficient_assets";
  positions: Position[];
  total_value: number | null;
  position_count: number;
  tickers: string[];
  weights: Record<string, number>;
  data_coverage: Record<string, DataCoverage>;
  correlation_status?: "ok" | "insufficient_data";
  full_correlation: Record<string, Record<string, number | null>>;
  downside_correlation: { pairs: { a: string; b: string; value: number | null; insufficient_data: boolean; low_confidence?: boolean; n_months: number }[]; average: number | null; insufficient_data: boolean; preliminary?: boolean; computed_pairs?: number; total_pairs?: number; insufficient_pairs?: number };
  diagnosis: { finding: string; evidence: string; interpretation: string; implication: string; limitations: string } | null;
  concentrated_exposure?: { a: string; b: string; value: number; combined_weight_pct: number }[];
  risk_contributions?: { contributions_pct: Record<string, number>; portfolio_monthly_volatility_pct: number; covered_pairs: number; total_pairs: number } | null;
  correlation_insights: { pairs: PairInsight[]; summary: CorrelationSummaryData | null; considerations: string } | null;
  analysis_period: { start: string; end: string } | null;
  correlation_education: { reference_scale: ReferenceScaleRow[] } | null;
  risk: {
    status: "ok" | "insufficient_data";
    annualized_volatility_pct: number | null;
    max_drawdown_pct: number | null;
    weighted_beta: number | null;
    weighted_beta_coverage_pct?: number | null;
    excluded_tickers?: string[];
    volatility_explanation?: string;
    drawdown_explanation?: string;
    beta_explanation?: string;
  };
  reference_index?: string;
  source?: "real" | "hypothetical";
  portfolio_name?: string | null;
};

function formatMoney(value: number | null): string {
  if (value == null) return "—";
  return value.toLocaleString("es-MX", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

export default function PortfolioXRayPage() {
  return (
    <Suspense fallback={null}>
      <PortfolioXRayPageInner />
    </Suspense>
  );
}

function PortfolioXRayPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const plusThemeStyle = usePlusTheme();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [data, setData] = useState<CorrelationResponse | null>(null);
  const [selectedPair, setSelectedPair] = useState<{ a: string; b: string } | null>(null);
  const [ciOpen, setCiOpen] = useState(false);
  const [ciModule, setCiModule] = useState(0);
  const [ciPairKey, setCiPairKey] = useState<string | null>(null);

  // Fase 3 (2027-01-01) — selector de fuente: portafolio real o uno
  // hipotético guardado en Strategy Lab. `source`/`activeKey` reflejan lo
  // que se está mostrando AHORA MISMO (no solo lo seleccionado en el menú),
  // para que el banner "MODO HIPOTÉTICO" nunca quede desincronizado.
  const [savedPortfolios, setSavedPortfolios] = useState<SavedPortfolioSummary[]>([]);
  const [source, setSource] = useState<"real" | "hypothetical">("real");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);

  // Fase 4 (2027-01-01) — Portfolio Lab (antes /etf/lab, independiente) se
  // consolida como una segunda pestaña aquí, reutilizando PortfolioLabScreen
  // sin cambios (misma lógica, ningún cálculo reimplementado). Deep-link
  // desde /etf con ?tab=lab; /etf/lab ahora redirige aquí.
  const [activeTab, setActiveTab] = useState<"correlacion" | "exposicion">(
    searchParams.get("tab") === "lab" ? "exposicion" : "correlacion"
  );

  useEffect(() => {
    savedPortfoliosApi.list().then((res) => setSavedPortfolios(res.data)).catch(() => {});
  }, []);

  async function loadReal() {
    setLoading(true);
    setError(false);
    setSource("real");
    setActiveKey(null);
    try {
      const res = await portfolioExposureApi.getCorrelation();
      setData(res.data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  async function loadHypothetical(sp: SavedPortfolioSummary) {
    setLoading(true);
    setError(false);
    setSource("hypothetical");
    setActiveKey(sp.portfolio_key);
    setSourceMenuOpen(false);
    try {
      const allocations = Object.fromEntries(sp.allocations.map((a) => [a.ticker, a.weight_pct]));
      const res = await portfolioExposureApi.getHypotheticalCorrelation(allocations, sp.name);
      setData(res.data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  function load() {
    if (source === "hypothetical" && activeKey) {
      const sp = savedPortfolios.find((s) => s.portfolio_key === activeKey);
      if (sp) { loadHypothetical(sp); return; }
    }
    loadReal();
  }

  // Deep-link desde Strategy Lab (?source=hypothetical&key=...) — solo se
  // resuelve una vez que la lista de guardados ya cargó, para encontrar el
  // nombre/allocations del portafolio elegido.
  useEffect(() => {
    const wantedKey = searchParams.get("key");
    if (searchParams.get("source") === "hypothetical" && wantedKey && savedPortfolios.length > 0) {
      const sp = savedPortfolios.find((s) => s.portfolio_key === wantedKey);
      if (sp) { loadHypothetical(sp); return; }
    }
    if (data === null) loadReal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedPortfolios]);

  const hasPositions = !!data && data.position_count > 0;
  const canCorrelate = !!data && data.status === "ok"; // >= 2 activos verificables
  const matrix = canCorrelate && data ? data.tickers.map((a) => data.tickers.map((b) => data.full_correlation[a]?.[b] ?? null)) : [];
  const downsidePairs: DownsidePair[] = canCorrelate && data
    ? data.downside_correlation.pairs.map((p) => ({ pairLabel: `${p.a} ↔ ${p.b}`, value: p.value, insufficientData: p.insufficient_data, lowConfidence: p.low_confidence }))
    : [];
  const selectedInsight: PairInsight | null = selectedPair && data?.correlation_insights
    ? data.correlation_insights.pairs.find((p) => (p.a === selectedPair.a && p.b === selectedPair.b) || (p.a === selectedPair.b && p.b === selectedPair.a)) ?? null
    : null;
  const positionNames: Record<string, string | null> = data ? Object.fromEntries(data.positions.map((p) => [p.ticker, p.name])) : {};
  const topWeightPct = data && Object.keys(data.weights).length > 0 ? Math.max(...Object.values(data.weights)) * 100 : null;

  return (
    <div className="flex h-screen overflow-hidden" style={plusThemeStyle}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <div className="max-w-5xl mx-auto px-4 pt-6">
            <button onClick={() => router.push("/etf")} className="flex items-center gap-1.5 text-[12px] mb-3" style={{ color: "var(--muted)" }}>
              <ArrowLeft className="w-3.5 h-3.5" /> Explorar ETFs
            </button>

            {/* Fase 4 — Portfolio Lab (antes /etf/lab) consolidado aquí como
                una segunda pestaña, sin perder ninguna de sus funciones
                (exposición sector/geografía, overlap ETF, comparación). */}
            <div className="flex items-center gap-2 mb-2">
              <button
                type="button"
                onClick={() => setActiveTab("correlacion")}
                className="px-3 py-1.5 rounded-full text-[12px] font-bold"
                style={{ background: activeTab === "correlacion" ? PLUS_ACCENT : "var(--raised)", color: activeTab === "correlacion" ? "#06120D" : "var(--sub)" }}
              >
                Correlación y riesgo
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("exposicion")}
                className="px-3 py-1.5 rounded-full text-[12px] font-bold"
                style={{ background: activeTab === "exposicion" ? PLUS_ACCENT : "var(--raised)", color: activeTab === "exposicion" ? "#06120D" : "var(--sub)" }}
              >
                Exposición y costos (ETFs)
              </button>
            </div>
          </div>

          {activeTab === "exposicion" ? (
            <PortfolioLabScreen />
          ) : (
          <div className="max-w-3xl mx-auto px-4 pb-6">
            <Eyebrow color={PLUS_ACCENT}>Nuvos Plus</Eyebrow>
            <h1 className="text-[26px] sm:text-3xl font-black mb-1.5 tracking-tight" style={{ color: "var(--text)" }}>Portfolio X-Ray</h1>
            <p className="text-[13.5px] leading-relaxed mb-4 max-w-xl" style={{ color: "var(--sub)" }}>
              Un diagnóstico cuantitativo de qué tan diversificado está tu portafolio: cómo se mueven tus activos entre sí, y qué tanto se parecen justo cuando el mercado cae.
            </p>

            {/* Selector de fuente (Fase 3) — real vs. hipotético guardado en
                Strategy Lab. Nunca puede modificar el portafolio real desde
                aquí: solo lee, nunca escribe. */}
            <div className="relative mb-3">
              <button
                type="button"
                onClick={() => setSourceMenuOpen((v) => !v)}
                className="flex items-center gap-2 px-3 py-2 rounded-lg text-[12px] font-bold"
                style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
              >
                {source === "hypothetical" ? <FlaskConical className="w-3.5 h-3.5" style={{ color: HYPOTHETICAL_ACCENT }} /> : null}
                {source === "real" ? "Mi portafolio real" : (data?.portfolio_name || "Portafolio hipotético")}
                <ChevronDown className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />
              </button>
              {sourceMenuOpen && (
                <div className="absolute z-10 mt-1 w-64 rounded-lg overflow-hidden" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                  <button
                    type="button"
                    onClick={() => { setSourceMenuOpen(false); loadReal(); }}
                    className="w-full text-left px-3 py-2 text-[12px] font-semibold"
                    style={{ color: source === "real" ? PLUS_ACCENT : "var(--text)" }}
                  >
                    Mi portafolio real
                  </button>
                  {savedPortfolios.length > 0 && <div style={{ borderTop: "1px solid var(--border)" }} />}
                  {savedPortfolios.map((sp) => (
                    <button
                      key={sp.portfolio_key}
                      type="button"
                      onClick={() => loadHypothetical(sp)}
                      className="w-full text-left px-3 py-2 text-[12px] font-semibold truncate"
                      style={{ color: source === "hypothetical" && activeKey === sp.portfolio_key ? HYPOTHETICAL_ACCENT : "var(--text)" }}
                    >
                      {sp.name}
                    </button>
                  ))}
                  <div style={{ borderTop: "1px solid var(--border)" }} />
                  <button
                    type="button"
                    onClick={() => router.push("/plus/simulator")}
                    className="w-full text-left px-3 py-2 text-[12px] font-semibold"
                    style={{ color: PLUS_ACCENT }}
                  >
                    + Crear portafolio hipotético
                  </button>
                </div>
              )}
            </div>

            {source === "hypothetical" && !loading && !error && (
              <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-lg" style={{ background: `${HYPOTHETICAL_ACCENT}1A`, border: `1px solid ${HYPOTHETICAL_ACCENT}55` }}>
                <FlaskConical className="w-3.5 h-3.5 shrink-0" style={{ color: HYPOTHETICAL_ACCENT }} />
                <p className="text-[11.5px] font-bold" style={{ color: HYPOTHETICAL_ACCENT }}>
                  MODO HIPOTÉTICO{data?.portfolio_name ? ` · ${data.portfolio_name}` : ""} — este análisis no es tu portafolio real, no puede modificarlo.
                </p>
              </div>
            )}

            {loading && (
              <GlowCard tint={PLUS_ACCENT} className="mb-4">
                <p className="text-[12.5px] flex items-center gap-2" style={{ color: "var(--sub)" }}>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" /> Analizando tu portafolio…
                </p>
              </GlowCard>
            )}

            {!loading && error && (
              <GlowCard tint="#f43f5e" className="mb-4">
                <p className="text-[12.5px] flex items-center gap-2 mb-2" style={{ color: "#f43f5e" }}>
                  <AlertTriangle className="w-4 h-4 shrink-0" /> No pudimos analizar tu portafolio en este momento.
                </p>
                <button onClick={load} className="text-[12px] font-bold underline" style={{ color: "#f43f5e" }}>Reintentar</button>
              </GlowCard>
            )}

            {!loading && !error && data && !hasPositions && (
              <GlowCard tint={PLUS_ACCENT} className="mb-4">
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--sub)" }}>
                  Todavía no tienes posiciones registradas en tu portafolio. Agrega al menos una posición en Patrimonio y vuelve aquí para ver tu diagnóstico.
                </p>
              </GlowCard>
            )}

            {/* Tu portafolio — SIEMPRE visible si hay posiciones, sin importar
                si el análisis cuantitativo de correlación pudo calcularse. */}
            {!loading && !error && data && hasPositions && (
              <>
                <GlowCard tint={source === "hypothetical" ? HYPOTHETICAL_ACCENT : PLUS_ACCENT} className="mb-4">
                  <div className="flex items-baseline justify-between mb-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                      {source === "hypothetical" ? "Portafolio hipotético" : "Tu portafolio"}
                    </p>
                    {source === "real" && <p className="text-[12px] font-bold" style={{ color: "var(--text)" }}>{formatMoney(data.total_value)}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {data.positions.map((p) => (
                      <span key={p.ticker} className="flex items-center gap-1.5 text-[12px] font-bold pl-1.5 pr-2.5 py-1 rounded-lg" style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}>
                        <StockAvatar ticker={p.ticker} px={16} />
                        {p.ticker}{p.weight_pct != null ? ` · ${p.weight_pct.toFixed(0)}%` : ""}
                        {!p.verifiable && <span className="ml-1" style={{ color: "var(--dim)" }}>(sin verificar)</span>}
                      </span>
                    ))}
                  </div>
                </GlowCard>

                {!canCorrelate && (
                  <GlowCard tint={PLUS_ACCENT} className="mb-4">
                    <p className="text-[13px] leading-relaxed" style={{ color: "var(--sub)" }}>
                      Necesitas al menos 2 posiciones verificables para calcular correlación y diversificación.
                      {data.risk.status === "ok" ? " Mientras tanto, abajo tienes el riesgo general de tu posición actual." : " Agrega otra posición verificable para desbloquear este análisis."}
                    </p>
                  </GlowCard>
                )}

                {canCorrelate && (
                  <>
                    <button
                      type="button"
                      onClick={() => { setCiModule(0); setCiPairKey(null); setCiOpen(true); }}
                      className="w-full mb-4 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl"
                      style={{ background: "#020c06", border: "1px solid rgba(22,163,74,0.32)" }}
                    >
                      <span className="text-[12px] font-bold" style={{ color: "#4ADE80" }}>Correlation Intelligence →</span>
                      <span className="text-[10.5px]" style={{ color: "#9CB3A3" }}>Entiende cómo se relacionan tus inversiones en menos de 2 minutos</span>
                    </button>

                    {data.correlation_status === "insufficient_data" && (
                      <GlowCard tint="#f59e0b" className="mb-4">
                        <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
                          Todavía no hay suficientes meses de historial compartido entre tus activos para calcular correlación de forma confiable. Esto mejora solo con el tiempo, conforme se acumule historial de precios.
                        </p>
                      </GlowCard>
                    )}

                    {/* Matriz de correlación completa */}
                    <GlowCard tint={PLUS_ACCENT} className="mb-4">
                      <div className="flex items-center gap-2 mb-1">
                        <IconSquare color={PLUS_ACCENT} size={28}><Grid3x3 className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                        <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Matriz de correlación</p>
                        <InfoTooltip text="Cercano a +1: los activos tienden a moverse en la misma dirección. Cercano a 0: existe poca relación lineal entre sus rendimientos. Cercano a -1: tienden a moverse en direcciones opuestas." />
                      </div>
                      <p className="text-[11.5px] leading-relaxed mb-2 ml-10" style={{ color: "var(--dim)" }}>
                        Qué tan parecido se mueve cada par de activos entre sí, usando sus retornos mensuales. 1.00 significa que se mueven idénticos; 0 significa que no hay relación. Una celda "—" significa que ese par todavía no tiene suficiente historial compartido.
                      </p>
                      <div className="ml-10">
                        <CorrelationLegend />
                        <CorrelationHeatmap
                          tickers={data.tickers}
                          matrix={matrix}
                          selected={selectedPair}
                          onCellClick={(a, b) => setSelectedPair((prev) => (prev && ((prev.a === a && prev.b === b) || (prev.a === b && prev.b === a)) ? null : { a, b }))}
                        />
                      </div>
                      <p className="text-[10px] leading-relaxed mt-2 ml-10" style={{ color: "var(--dim)" }}>
                        Toca cualquier celda para ver qué significa esa correlación y cómo afecta a tu portafolio.
                      </p>
                      {selectedInsight && data.correlation_insights && (
                        <div className="mt-3 ml-10">
                          <CorrelationPairPanel
                            insight={selectedInsight}
                            names={positionNames}
                            period={data.analysis_period}
                            considerations={data.correlation_insights.considerations}
                            onClose={() => setSelectedPair(null)}
                          />
                          <button
                            type="button"
                            onClick={() => { setCiModule(3); setCiPairKey(`${selectedInsight.a}-${selectedInsight.b}`); setCiOpen(true); }}
                            className="text-[11.5px] font-bold mt-1"
                            style={{ color: PLUS_ACCENT }}
                          >
                            Profundizar en Correlation Intelligence →
                          </button>
                        </div>
                      )}
                      {data.correlation_insights?.summary && (
                        <CorrelationSummary summary={data.correlation_insights.summary} topWeightPct={topWeightPct} />
                      )}
                      <p className="text-[10.5px] leading-relaxed mt-3 ml-10 flex items-start gap-1.5" style={{ color: "var(--dim)" }}>
                        <Info className="w-3 h-3 shrink-0 mt-0.5" />
                        La correlación no es una medida completa del riesgo ni garantiza que tu portafolio esté bien diversificado — es solo una de varias señales.
                      </p>
                    </GlowCard>

                    {/* Correlación en caídas */}
                    <GlowCard tint={PLUS_ACCENT} className="mb-4">
                      <div className="flex items-center gap-2 mb-1">
                        <IconSquare color={PLUS_ACCENT} size={28}><TrendingDown className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                        <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Correlación en caídas</p>
                      </div>
                      <p className="text-[11.5px] leading-relaxed mb-3 ml-10" style={{ color: "var(--dim)" }}>
                        La correlación de arriba usa todos los meses disponibles. Esta otra mira solo los meses en que el {data.reference_index ? "S&P 500" : "mercado"} cayó — y responde una pregunta distinta: <strong style={{ color: "var(--sub)" }}>¿tus activos caen juntos, aunque normalmente no estén muy correlacionados?</strong> Es una señal real de qué tan protegido estás cuando más importa.
                      </p>
                      <div className="ml-10">
                        <DownsideCorrelationBars pairs={downsidePairs} average={data.downside_correlation.average} preliminary={data.downside_correlation.preliminary} computedPairs={data.downside_correlation.computed_pairs} totalPairs={data.downside_correlation.total_pairs} />
                      </div>
                      <p className="text-[10.5px] leading-relaxed mt-3 ml-10 flex items-start gap-1.5" style={{ color: "var(--dim)" }}>
                        <Info className="w-3 h-3 shrink-0 mt-0.5" />
                        Un par marcado "—" no tiene suficientes meses de caída del mercado en el periodo analizado para calcular una correlación confiable.
                      </p>
                    </GlowCard>

                    {/* Diagnóstico de diversificación — generado por el backend,
                        nunca reimplementado aquí. */}
                    {data.diagnosis && (
                      <GlowCard tint={PLUS_ACCENT} strong className="mb-4" style={{ border: `1px solid ${PLUS_ACCENT}66` }}>
                        <div className="flex items-center gap-2 mb-1">
                          <IconSquare color={PLUS_ACCENT} size={28}><Activity className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                          <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Diagnóstico de diversificación</p>
                        </div>
                        <p className="text-[10px] font-bold uppercase tracking-wide mb-3 ml-10" style={{ color: PLUS_ACCENT }}>El diferenciador de Nuvos Plus</p>
                        <div className="ml-10 space-y-2.5">
                          <p className="text-[15px] font-black leading-snug" style={{ color: "var(--text)" }}>{data.diagnosis.finding}</p>
                          <p className="text-[12px] leading-relaxed" style={{ color: "var(--sub)" }}><span className="font-bold" style={{ color: "var(--muted)" }}>Datos que lo respaldan: </span>{data.diagnosis.evidence}</p>
                          <p className="text-[12px] leading-relaxed" style={{ color: "var(--sub)" }}><span className="font-bold" style={{ color: "var(--muted)" }}>Qué significa: </span>{data.diagnosis.interpretation}</p>
                          <p className="text-[12px] leading-relaxed font-semibold" style={{ color: PLUS_ACCENT }}>{data.diagnosis.implication}</p>

                          {data.concentrated_exposure && data.concentrated_exposure.length > 0 && (
                            <div className="rounded-lg p-2.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                              <p className="text-[10px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>Exposición conjunta a activos correlacionados</p>
                              {data.concentrated_exposure.map((p) => (
                                <p key={`${p.a}-${p.b}`} className="flex items-center gap-1.5 text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
                                  <StockAvatar ticker={p.a} px={15} />
                                  {p.a}
                                  <span style={{ color: "var(--dim)" }}>↔</span>
                                  <StockAvatar ticker={p.b} px={15} />
                                  {p.b}: {p.value.toFixed(2)} de correlación, {p.combined_weight_pct.toFixed(0)}% del portafolio combinado.
                                </p>
                              ))}
                            </div>
                          )}

                          {data.risk_contributions && (
                            <div className="rounded-lg p-2.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                              <p className="text-[10px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                                Contribución de riesgo estimada (matriz de covarianza, no solo peso nominal)
                              </p>
                              {Object.entries(data.risk_contributions.contributions_pct).sort((a, b) => b[1] - a[1]).map(([ticker, pct]) => (
                                <div key={ticker} className="flex items-center gap-2 mb-1">
                                  <span className="flex items-center gap-1.5 text-[11px] font-semibold w-20 shrink-0" style={{ color: "var(--sub)" }}>
                                    <StockAvatar ticker={ticker} px={15} />
                                    {ticker}
                                  </span>
                                  <div className="flex-1 h-2 rounded-full overflow-hidden" style={{ background: "var(--border)" }}>
                                    <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: PLUS_ACCENT }} />
                                  </div>
                                  <span className="text-[11px] font-bold w-10 text-right shrink-0" style={{ color: "var(--text)" }}>{pct.toFixed(0)}%</span>
                                </div>
                              ))}
                              {data.risk_contributions.covered_pairs < data.risk_contributions.total_pairs && (
                                <p className="text-[10px] mt-1" style={{ color: "var(--dim)" }}>
                                  Calculado con {data.risk_contributions.covered_pairs} de {data.risk_contributions.total_pairs} pares (el resto no tiene suficiente historial en común todavía).
                                </p>
                              )}
                            </div>
                          )}

                          <p className="text-[11px] leading-relaxed" style={{ color: "var(--dim)" }}><span className="font-bold">Limitaciones: </span>{data.diagnosis.limitations}</p>
                        </div>
                      </GlowCard>
                    )}
                  </>
                )}

                {/* Riesgo general — independiente de si la correlación pudo
                    calcularse; funciona desde 1 solo activo verificable. */}
                <GlowCard tint={PLUS_ACCENT} className="mb-4">
                  <div className="flex items-center gap-2 mb-3">
                    <IconSquare color={PLUS_ACCENT} size={28}><ShieldAlert className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                    <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Riesgo general del portafolio</p>
                  </div>
                  {data.risk.status === "ok" ? (
                    <>
                      <div className="grid grid-cols-3 gap-2.5 ml-10">
                        <RaisedTile tint={PLUS_ACCENT}>
                          <div className="flex items-center gap-1 mb-1">
                            <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Riesgo anualizado</p>
                            <InfoTooltip text={`Qué tanto ha subido y bajado el valor combinado de tu portafolio — más alto significa un camino más agitado. Necesita suficientes días de historial; si no, se muestra '—'.${data.analysis_period ? ` Periodo: ${data.analysis_period.start} a ${data.analysis_period.end}.` : ""}`} />
                          </div>
                          <p className="text-lg font-black" style={{ color: "var(--text)" }}>{data.risk.annualized_volatility_pct?.toFixed(1) ?? "—"}%</p>
                        </RaisedTile>
                        <RaisedTile tint={PLUS_ACCENT}>
                          <div className="flex items-center gap-1 mb-1">
                            <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Máxima caída histórica</p>
                            <InfoTooltip text={`La mayor caída que habría sufrido tu portafolio combinado desde un máximo, en el periodo analizado.${data.analysis_period ? ` Periodo: ${data.analysis_period.start} a ${data.analysis_period.end}.` : ""}`} />
                          </div>
                          <p className="text-lg font-black" style={{ color: "#f43f5e" }}>{data.risk.max_drawdown_pct?.toFixed(1) ?? "—"}%</p>
                        </RaisedTile>
                        <RaisedTile tint={PLUS_ACCENT}>
                          <div className="flex items-center gap-1 mb-1">
                            <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Beta ponderado</p>
                            <InfoTooltip text={`Qué tan sensible es tu portafolio a los movimientos del mercado de referencia — 1.0 significa que se mueve, en promedio, igual que el mercado.${data.analysis_period ? ` Periodo: ${data.analysis_period.start} a ${data.analysis_period.end}.` : ""}`} />
                          </div>
                          <p className="text-lg font-black" style={{ color: "var(--text)" }}>{data.risk.weighted_beta?.toFixed(2) ?? "—"}</p>
                          {data.risk.weighted_beta_coverage_pct != null && data.risk.weighted_beta_coverage_pct < 100 && (
                            <p className="text-[9.5px] mt-1" style={{ color: "var(--dim)" }}>Cubre {data.risk.weighted_beta_coverage_pct.toFixed(0)}% del portafolio</p>
                          )}
                        </RaisedTile>
                      </div>
                      <div className="grid grid-cols-3 gap-2.5 ml-10 mt-2">
                        {data.risk.volatility_explanation && <p className="text-[10.5px] leading-relaxed" style={{ color: "var(--dim)" }}>{data.risk.volatility_explanation}</p>}
                        {data.risk.drawdown_explanation && <p className="text-[10.5px] leading-relaxed" style={{ color: "var(--dim)" }}>{data.risk.drawdown_explanation}</p>}
                        {data.risk.beta_explanation && <p className="text-[10.5px] leading-relaxed" style={{ color: "var(--dim)" }}>{data.risk.beta_explanation}</p>}
                      </div>
                      {data.risk.excluded_tickers && data.risk.excluded_tickers.length > 0 && (
                        <p className="text-[11px] leading-relaxed mt-3 ml-10" style={{ color: "var(--dim)" }}>
                          {data.risk.excluded_tickers.join(", ")} {data.risk.excluded_tickers.length === 1 ? "no entra" : "no entran"} en este cálculo por un hueco en su historial de precios — el resto de tu portafolio sí se analizó.
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-[12px] ml-10" style={{ color: "var(--muted)" }}>No hay suficiente historial todavía para calcular el riesgo del portafolio.</p>
                  )}
                </GlowCard>
              </>
            )}

            <p className="text-[10.5px] leading-relaxed mt-2" style={{ color: "var(--dim)" }}>
              {source === "hypothetical"
                ? "Calculado sobre datos históricos reales, pero para una combinación hipotética de activos — no tu portafolio real. No es una predicción de rendimientos futuros ni una recomendación de inversión."
                : "Calculado sobre datos históricos reales de tu portafolio. No es una predicción de rendimientos futuros ni una recomendación de inversión."}
            </p>
          </div>
          )}
        </div>
      </div>
      {activeTab === "correlacion" && data?.correlation_education && (
        <CorrelationIntelligence
          open={ciOpen}
          onClose={() => setCiOpen(false)}
          referenceScale={data.correlation_education.reference_scale}
          pairs={data.correlation_insights?.pairs ?? []}
          period={data.analysis_period}
          initialModule={ciModule}
          initialPairKey={ciPairKey}
        />
      )}
    </div>
  );
}
