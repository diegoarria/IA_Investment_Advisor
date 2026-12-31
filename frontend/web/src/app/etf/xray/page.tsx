"use client";

// Nuvos Plus — Portfolio X-Ray (rediseño 2026-12-31, Diego: reemplaza por
// completo la "Radiografía de ETFs" sector/geografía — ahora es un
// diagnóstico cuantitativo: matriz de correlación completa + correlación en
// caídas ("downside correlation") entre los activos reales del usuario.
//
// Fase 4 (prototipo navegable): los números de correlación son de
// DEMOSTRACIÓN — no existe todavía ningún cálculo de correlación en el
// backend (confirmado por auditoría: no hay correlation/covariance/Sharpe
// en ningún lado del repo salvo texto educativo). Ver
// docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición
// estadística exacta de cada métrica — es la que se implementará cuando se
// conecte el cálculo real. El endpoint sector/geografía
// (GET /api/portfolio-exposure/etf-xray/{id}) y sus componentes
// (PositionsView/SectorsView/GeographyView) NO se tocan ni se eliminan —
// solo esta pantalla deja de consumirlos.
import { useRouter } from "next/navigation";
import { ArrowLeft, Activity, Grid3x3, TrendingDown, ShieldAlert, Info } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { useState } from "react";
import { GlowCard, Eyebrow, IconSquare, RaisedTile } from "@/components/subvaluadas/radarUi";
import { usePlusTheme, PLUS_ACCENT } from "@/lib/plusTheme";
import DemoBadge from "@/components/plus/DemoBadge";
import CorrelationHeatmap from "@/components/plus/CorrelationHeatmap";
import DownsideCorrelationBars, { type DownsidePair } from "@/components/plus/DownsideCorrelationBars";

// Portafolio de demostración — 4 activos genéricos, NO tomados del Excel de
// referencia (tickers y cifras distintos a propósito; ningún texto ni
// branding de ese documento se reutiliza aquí). En producción esta pantalla
// lee el portafolio REAL del usuario.
const DEMO_TICKERS = ["AAPL", "MSFT", "JNJ", "SPY"];
const DEMO_WEIGHTS = [35, 30, 20, 15];

// Matriz de correlación completa (demo) — simétrica, diagonal = 1.
const DEMO_FULL_CORRELATION: number[][] = [
  [1.00, 0.61, 0.18, 0.74],
  [0.61, 1.00, 0.22, 0.69],
  [0.18, 0.22, 1.00, 0.31],
  [0.74, 0.69, 0.31, 1.00],
];

const DEMO_DOWNSIDE_PAIRS: DownsidePair[] = [
  { pairLabel: "AAPL ↔ MSFT", value: 0.78 },
  { pairLabel: "AAPL ↔ SPY", value: 0.85 },
  { pairLabel: "MSFT ↔ SPY", value: 0.81 },
  { pairLabel: "AAPL ↔ JNJ", value: 0.24 },
  { pairLabel: "MSFT ↔ JNJ", value: null, insufficientData: true },
  { pairLabel: "JNJ ↔ SPY", value: 0.33 },
];
const DEMO_DOWNSIDE_AVERAGE = 0.602;

const DEMO_VOLATILITY_PCT = 14.8;
const DEMO_MAX_DRAWDOWN_PCT = -22.3;
const DEMO_WEIGHTED_BETA = 1.07;

function buildDiversificationDiagnosis(fullAvg: number, downsideAvg: number): string {
  const gap = downsideAvg - fullAvg;
  if (gap > 0.15) {
    return `En promedio tus activos no están muy correlacionados (${fullAvg.toFixed(2)}), pero tienden a moverse juntos en los meses en que el mercado cae (${downsideAvg.toFixed(2)}). Eso significa que parte de la protección que esperas de la diversificación puede desaparecer justo cuando más la necesitas.`;
  }
  if (gap > 0.02) {
    return `Tus activos muestran una correlación algo mayor en caídas (${downsideAvg.toFixed(2)}) que en promedio (${fullAvg.toFixed(2)}) — una diferencia moderada, consistente con lo que suele pasar en mercados bajistas.`;
  }
  return `La correlación entre tus activos se mantiene relativamente estable tanto en promedio (${fullAvg.toFixed(2)}) como en los meses de caída del mercado (${downsideAvg.toFixed(2)}) — no hay señales de que tu diversificación se debilite justo cuando el mercado cae.`;
}

function averageOffDiagonal(matrix: number[][]): number {
  let sum = 0, count = 0;
  for (let i = 0; i < matrix.length; i++) {
    for (let j = 0; j < matrix.length; j++) {
      if (i !== j) { sum += matrix[i][j]; count += 1; }
    }
  }
  return count > 0 ? sum / count : 0;
}

export default function PortfolioXRayPage() {
  const router = useRouter();
  const plusThemeStyle = usePlusTheme();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const fullAvg = averageOffDiagonal(DEMO_FULL_CORRELATION);
  const diagnosis = buildDiversificationDiagnosis(fullAvg, DEMO_DOWNSIDE_AVERAGE);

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

            <div className="flex items-center gap-2 mb-2.5">
              <Eyebrow color={PLUS_ACCENT}>Nuvos Plus</Eyebrow>
              <DemoBadge />
            </div>
            <h1 className="text-[26px] sm:text-3xl font-black mb-1.5 tracking-tight" style={{ color: "var(--text)" }}>Portfolio X-Ray</h1>
            <p className="text-[13.5px] leading-relaxed mb-6 max-w-xl" style={{ color: "var(--sub)" }}>
              Un diagnóstico cuantitativo de qué tan diversificado está tu portafolio: cómo se mueven tus activos entre sí, y qué tanto se parecen justo cuando el mercado cae. En producción se usará tu portafolio real — esta vista previa usa un portafolio de demostración de 4 activos.
            </p>

            {/* Portafolio de demostración */}
            <GlowCard tint={PLUS_ACCENT} className="mb-4">
              <p className="text-[11px] font-bold uppercase tracking-wide mb-2" style={{ color: "var(--muted)" }}>Portafolio de demostración</p>
              <div className="flex flex-wrap gap-2">
                {DEMO_TICKERS.map((t, i) => (
                  <span key={t} className="text-[12px] font-bold px-2.5 py-1 rounded-lg" style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}>
                    {t} · {DEMO_WEIGHTS[i]}%
                  </span>
                ))}
              </div>
            </GlowCard>

            {/* Matriz de correlación completa */}
            <GlowCard tint={PLUS_ACCENT} strong className="mb-4">
              <div className="flex items-center gap-2 mb-1">
                <IconSquare color={PLUS_ACCENT} size={28}><Grid3x3 className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Matriz de correlación</p>
              </div>
              <p className="text-[11.5px] leading-relaxed mb-3 ml-10" style={{ color: "var(--dim)" }}>
                Qué tan parecido se mueve cada par de activos entre sí, usando sus retornos mensuales de los últimos años. 1.00 significa que se mueven idénticos; 0 significa que no hay relación.
              </p>
              <CorrelationHeatmap tickers={DEMO_TICKERS} matrix={DEMO_FULL_CORRELATION} />
            </GlowCard>

            {/* Correlación en caídas */}
            <GlowCard tint={PLUS_ACCENT} className="mb-4">
              <div className="flex items-center gap-2 mb-1">
                <IconSquare color={PLUS_ACCENT} size={28}><TrendingDown className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Correlación en caídas</p>
              </div>
              <p className="text-[11.5px] leading-relaxed mb-3 ml-10" style={{ color: "var(--dim)" }}>
                La correlación de arriba usa todos los meses disponibles. Esta otra mira solo los meses en que el mercado cayó — y responde una pregunta distinta: <strong style={{ color: "var(--sub)" }}>¿tus activos caen juntos, aunque normalmente no estén muy correlacionados?</strong> Es una señal real de qué tan protegido estás cuando más importa.
              </p>
              <DownsideCorrelationBars pairs={DEMO_DOWNSIDE_PAIRS} average={DEMO_DOWNSIDE_AVERAGE} />
              <p className="text-[10.5px] leading-relaxed mt-3 flex items-start gap-1.5" style={{ color: "var(--dim)" }}>
                <Info className="w-3 h-3 shrink-0 mt-0.5" />
                Un par marcado "—" no tiene suficientes meses de caída del mercado en el periodo analizado para calcular una correlación confiable.
              </p>
            </GlowCard>

            {/* Diagnóstico de diversificación */}
            <GlowCard tint={PLUS_ACCENT} strong className="mb-4">
              <div className="flex items-center gap-2 mb-2">
                <IconSquare color={PLUS_ACCENT} size={28}><Activity className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Diagnóstico de diversificación</p>
              </div>
              <p className="text-[12.5px] leading-relaxed ml-10" style={{ color: "var(--sub)" }}>{diagnosis}</p>
            </GlowCard>

            {/* Riesgo general */}
            <GlowCard tint={PLUS_ACCENT} className="mb-4">
              <div className="flex items-center gap-2 mb-3">
                <IconSquare color={PLUS_ACCENT} size={28}><ShieldAlert className="w-3.5 h-3.5" style={{ color: PLUS_ACCENT }} /></IconSquare>
                <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Riesgo general del portafolio</p>
              </div>
              <div className="grid grid-cols-3 gap-2.5 ml-10">
                <RaisedTile tint={PLUS_ACCENT}>
                  <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>Riesgo anualizado</p>
                  <p className="text-lg font-black" style={{ color: "var(--text)" }}>{DEMO_VOLATILITY_PCT.toFixed(1)}%</p>
                </RaisedTile>
                <RaisedTile tint={PLUS_ACCENT}>
                  <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>Máxima caída histórica</p>
                  <p className="text-lg font-black" style={{ color: "#f43f5e" }}>{DEMO_MAX_DRAWDOWN_PCT.toFixed(1)}%</p>
                </RaisedTile>
                <RaisedTile tint={PLUS_ACCENT}>
                  <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>Beta ponderado</p>
                  <p className="text-lg font-black" style={{ color: "var(--text)" }}>{DEMO_WEIGHTED_BETA.toFixed(2)}</p>
                </RaisedTile>
              </div>
            </GlowCard>

            <p className="text-[10.5px] leading-relaxed mt-2" style={{ color: "var(--dim)" }}>
              Vista previa con datos de demostración — no son resultados reales de tu portafolio. La metodología exacta de cada indicador está documentada antes de conectarse a datos reales.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
