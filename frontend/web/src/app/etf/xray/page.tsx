"use client";

// Nuvos Plus — Portfolio X-Ray (rediseño 2026-12-31, Diego: reemplaza por
// completo la "Radiografía de ETFs" sector/geografía — ahora es un
// diagnóstico cuantitativo: matriz de correlación completa + correlación en
// caídas ("downside correlation") entre los activos REALES del usuario.
//
// 2026-12-31 (2a iteración): conectado al cálculo real
// (GET /api/portfolio-exposure/correlation/{id}) — ya no es un prototipo de
// demostración. El diagnóstico de diversificación se genera en el backend
// (correlation.py::build_diversification_diagnosis) y NUNCA se reimplementa
// aquí (Diego: "no duplicar lógica financiera"). Ver docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición estadística
// exacta de cada métrica. El endpoint sector/geografía
// (GET /api/portfolio-exposure/etf-xray/{id}) y sus componentes
// (PositionsView/SectorsView/GeographyView) NO se tocan ni se eliminan —
// solo esta pantalla dejó de consumirlos.
import { useRouter } from "next/navigation";
import { ArrowLeft, Activity, Grid3x3, TrendingDown, ShieldAlert, Info, Loader2, AlertTriangle } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { useEffect, useState } from "react";
import { GlowCard, Eyebrow, IconSquare, RaisedTile } from "@/components/subvaluadas/radarUi";
import { usePlusTheme, PLUS_ACCENT } from "@/lib/plusTheme";
import CorrelationHeatmap, { CorrelationLegend } from "@/components/plus/CorrelationHeatmap";
import DownsideCorrelationBars, { type DownsidePair } from "@/components/plus/DownsideCorrelationBars";
import InfoTooltip from "@/components/plus/InfoTooltip";
import InterpretPanel from "@/components/plus/InterpretPanel";
import { portfolioExposureApi } from "@/lib/api";

type CorrelationResponse = {
  status: "ok" | "insufficient_assets" | "insufficient_data";
  tickers: string[];
  weights: Record<string, number>;
  full_correlation: Record<string, Record<string, number | null>>;
  downside_correlation: { pairs: { a: string; b: string; value: number | null; insufficient_data: boolean; n_months: number }[]; average: number | null; insufficient_data: boolean };
  diagnosis: { finding: string; evidence: string; interpretation: string; implication: string } | null;
  risk: { annualized_volatility_pct: number | null; max_drawdown_pct: number | null; weighted_beta: number | null; weighted_beta_coverage_pct?: number | null; status: "ok" | "insufficient_data" };
  reference_index?: string;
  excluded_tickers?: string[];
};

export default function PortfolioXRayPage() {
  const router = useRouter();
  const plusThemeStyle = usePlusTheme();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [data, setData] = useState<CorrelationResponse | null>(null);

  async function load() {
    setLoading(true);
    setError(false);
    try {
      const res = await portfolioExposureApi.getCorrelation();
      setData(res.data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const matrix = data?.tickers.map((a) => data.tickers.map((b) => data.full_correlation[a]?.[b] ?? null)) ?? [];
  const downsidePairs: DownsidePair[] = (data?.downside_correlation.pairs ?? []).map((p) => ({
    pairLabel: `${p.a} ↔ ${p.b}`,
    value: p.value,
    insufficientData: p.insufficient_data,
  }));

  return (
    <div className="flex h-screen overflow-hidden" style={plusThemeStyle}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <div className="max-w-3xl mx-auto px-4 py-6">
            <button onClick={() => router.push("/etf")} className="flex items-center gap-1.5 text-[12px] mb-3" style={{ color: "var(--muted)" }}>
              <ArrowLeft className="w-3.5 h-3.5" /> Explorar ETFs
            </button>

            <Eyebrow color={PLUS_ACCENT}>Nuvos Plus</Eyebrow>
            <h1 className="text-[26px] sm:text-3xl font-black mb-1.5 tracking-tight" style={{ color: "var(--text)" }}>Portfolio X-Ray</h1>
            <p className="text-[13.5px] leading-relaxed mb-6 max-w-xl" style={{ color: "var(--sub)" }}>
              Un diagnóstico cuantitativo de qué tan diversificado está tu portafolio: cómo se mueven tus activos entre sí, y qué tanto se parecen justo cuando el mercado cae.
            </p>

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

            {!loading && !error && data?.status === "insufficient_assets" && (
              <GlowCard tint={PLUS_ACCENT} className="mb-4">
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--sub)" }}>
                  Necesitas al menos 2 posiciones reales en tu portafolio para poder diagnosticar correlación y diversificación. Agrega algunas posiciones en Patrimonio y vuelve aquí.
                </p>
              </GlowCard>
            )}

            {!loading && !error && data?.status === "insufficient_data" && (
              <GlowCard tint={PLUS_ACCENT} className="mb-4">
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--sub)" }}>
                  Tus posiciones no tienen suficiente historial de precios todavía para calcular correlación de forma confiable. Vuelve a intentarlo más adelante.
                </p>
              </GlowCard>
            )}

            {!loading && !error && data?.status === "ok" && (
              <>
                {data.excluded_tickers && data.excluded_tickers.length > 0 && (
                  <GlowCard tint="#f59e0b" className="mb-4">
                    <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
                      No incluimos {data.excluded_tickers.join(", ")} en este análisis — {data.excluded_tickers.length === 1 ? "fue agregado" : "fueron agregados"} hace poco y aún no {data.excluded_tickers.length === 1 ? "tiene" : "tienen"} suficiente historial de precios. El resto de tu portafolio sí se analizó.
                    </p>
                  </GlowCard>
                )}
                {/* Portafolio real del usuario */}
                <GlowCard tint={PLUS_ACCENT} className="mb-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide mb-2" style={{ color: "var(--muted)" }}>Tu portafolio</p>
                  <div className="flex flex-wrap gap-2">
                    {data.tickers.map((t) => (
                      <span key={t} className="text-[12px] font-bold px-2.5 py-1 rounded-lg" style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}>
                        {t} · {(data.weights[t] * 100).toFixed(0)}%
                      </span>
                    ))}
                  </div>
                </GlowCard>

                <InterpretPanel title="¿Cómo interpretar este análisis?" tint={PLUS_ACCENT}>
                  La matriz de correlación te dice qué tan parecido se mueve cada par de activos en promedio. La correlación en caídas responde una pregunta más específica: si tus activos caen juntos justo cuando el mercado cae, aunque en promedio no parezcan muy relacionados. El diagnóstico de abajo combina ambas lecturas con la concentración de tu portafolio para darte una conclusión concreta, no genérica.
                </InterpretPanel>

                {/* Matriz de correlación completa */}
                <GlowCard tint={PLUS_ACCENT} strong className="mb-4">
                  <div className="flex items-center gap-2 mb-1">
                    <IconSquare color={PLUS_ACCENT} size={28}><Grid3x3 className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                    <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Matriz de correlación</p>
                    <InfoTooltip text="Cercano a +1: los activos tienden a moverse en la misma dirección. Cercano a 0: existe poca relación lineal entre sus rendimientos. Cercano a -1: tienden a moverse en direcciones opuestas." />
                  </div>
                  <p className="text-[11.5px] leading-relaxed mb-2 ml-10" style={{ color: "var(--dim)" }}>
                    Qué tan parecido se mueve cada par de activos entre sí, usando sus retornos mensuales de los últimos años. 1.00 significa que se mueven idénticos; 0 significa que no hay relación.
                  </p>
                  <div className="ml-10">
                    <CorrelationLegend />
                    <CorrelationHeatmap tickers={data.tickers} matrix={matrix} />
                  </div>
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
                    La correlación de arriba usa todos los meses disponibles. Esta otra mira solo los meses en que el {data.reference_index ?? "mercado"} cayó — y responde una pregunta distinta: <strong style={{ color: "var(--sub)" }}>¿tus activos caen juntos, aunque normalmente no estén muy correlacionados?</strong> Es una señal real de qué tan protegido estás cuando más importa.
                  </p>
                  <div className="ml-10">
                    <DownsideCorrelationBars pairs={downsidePairs} average={data.downside_correlation.average} />
                  </div>
                  <p className="text-[10.5px] leading-relaxed mt-3 ml-10 flex items-start gap-1.5" style={{ color: "var(--dim)" }}>
                    <Info className="w-3 h-3 shrink-0 mt-0.5" />
                    Un par marcado "—" no tiene suficientes meses de caída del mercado en el periodo analizado para calcular una correlación confiable.
                  </p>
                </GlowCard>

                {/* Diagnóstico de diversificación — generado por el backend,
                    nunca reimplementado aquí. */}
                {data.diagnosis && (
                  <GlowCard tint={PLUS_ACCENT} strong className="mb-4">
                    <div className="flex items-center gap-2 mb-3">
                      <IconSquare color={PLUS_ACCENT} size={28}><Activity className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                      <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Diagnóstico de diversificación</p>
                    </div>
                    <div className="ml-10 space-y-2.5">
                      <p className="text-[13.5px] font-bold leading-snug" style={{ color: "var(--text)" }}>{data.diagnosis.finding}</p>
                      <p className="text-[12px] leading-relaxed" style={{ color: "var(--sub)" }}><span className="font-bold" style={{ color: "var(--muted)" }}>Evidencia: </span>{data.diagnosis.evidence}</p>
                      <p className="text-[12px] leading-relaxed" style={{ color: "var(--sub)" }}>{data.diagnosis.interpretation}</p>
                      <p className="text-[12px] leading-relaxed font-semibold" style={{ color: PLUS_ACCENT }}>{data.diagnosis.implication}</p>
                    </div>
                  </GlowCard>
                )}

                {/* Riesgo general */}
                <GlowCard tint={PLUS_ACCENT} className="mb-4">
                  <div className="flex items-center gap-2 mb-3">
                    <IconSquare color={PLUS_ACCENT} size={28}><ShieldAlert className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                    <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Riesgo general del portafolio</p>
                  </div>
                  {data.risk.status === "ok" ? (
                    <div className="grid grid-cols-3 gap-2.5 ml-10">
                      <RaisedTile tint={PLUS_ACCENT}>
                        <div className="flex items-center gap-1 mb-1">
                          <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Riesgo anualizado</p>
                          <InfoTooltip text="Qué tanto ha subido y bajado el valor combinado de tu portafolio — más alto significa un camino más agitado." />
                        </div>
                        <p className="text-lg font-black" style={{ color: "var(--text)" }}>{data.risk.annualized_volatility_pct?.toFixed(1) ?? "—"}%</p>
                      </RaisedTile>
                      <RaisedTile tint={PLUS_ACCENT}>
                        <div className="flex items-center gap-1 mb-1">
                          <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Máxima caída histórica</p>
                          <InfoTooltip text="La mayor caída que habría sufrido tu portafolio combinado desde un máximo, en el periodo analizado." />
                        </div>
                        <p className="text-lg font-black" style={{ color: "#f43f5e" }}>{data.risk.max_drawdown_pct?.toFixed(1) ?? "—"}%</p>
                      </RaisedTile>
                      <RaisedTile tint={PLUS_ACCENT}>
                        <div className="flex items-center gap-1 mb-1">
                          <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>Beta ponderado</p>
                          <InfoTooltip text="Qué tan sensible es tu portafolio a los movimientos del mercado en general — 1.0 significa que se mueve, en promedio, igual que el mercado." />
                        </div>
                        <p className="text-lg font-black" style={{ color: "var(--text)" }}>{data.risk.weighted_beta?.toFixed(2) ?? "—"}</p>
                        {data.risk.weighted_beta_coverage_pct != null && data.risk.weighted_beta_coverage_pct < 100 && (
                          <p className="text-[9.5px] mt-1" style={{ color: "var(--dim)" }}>Cubre {data.risk.weighted_beta_coverage_pct.toFixed(0)}% del portafolio</p>
                        )}
                      </RaisedTile>
                    </div>
                  ) : (
                    <p className="text-[12px] ml-10" style={{ color: "var(--muted)" }}>No hay suficiente historial para calcular el riesgo del portafolio todavía.</p>
                  )}
                </GlowCard>
              </>
            )}

            <p className="text-[10.5px] leading-relaxed mt-2" style={{ color: "var(--dim)" }}>
              Calculado sobre datos históricos reales de tu portafolio. No es una predicción de rendimientos futuros ni una recomendación de inversión.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
