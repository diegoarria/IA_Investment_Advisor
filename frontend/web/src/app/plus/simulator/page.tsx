"use client";

// Nuvos Plus — Strategy Lab (rediseño 2026-12-30, Diego: "diseño
// extraordinario... que ayude a entender riesgos, escenarios y
// estrategias, que no sea algo gratis en una IA o en Google").
//
// Reutiliza la lógica pura de asignación de Portfolio Lab (lib/
// portfolioLab.ts) y POST /api/portfolio-exposure/strategy-simulation
// (strategy_simulator.py), que ahora además devuelve:
//   - benchmarks: SPY y 60/40 sobre la MISMA ventana, con la MISMA
//     metodología TWRR que la estrategia del usuario — comparación
//     honesta, nunca una ventana distinta.
//   - stress_tests: 2 crisis históricas REALES (COVID 2020, mercado
//     bajista 2022) sobre la asignación del usuario — "escenarios" son
//     siempre hechos verificables del pasado, nunca una proyección.
//   - risk_profile: el perfil de riesgo declarado del usuario y si la
//     volatilidad resultante es típica/atípica para ese perfil —
//     descriptivo, nunca prescriptivo.
// El "valor que no se consigue gratis en una IA" es precisamente esto:
// un backtest real, contra benchmarks reales, sobre la composición EXACTA
// que el usuario armó, leído junto a SU perfil — no un texto genérico.

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Plus, Trash2, Loader2, AlertTriangle, Search, LineChart, Info, ArrowLeft, TrendingUp, TrendingDown, ShieldAlert, Sparkles, BarChart3, GitCompare, Repeat, Save, Copy, FolderOpen, Wallet, Pencil, Grid3x3 } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { GlowCard, Eyebrow, IconSquare, RaisedTile } from "@/components/subvaluadas/radarUi";
import StockAvatar from "@/components/StockAvatar";
import { etfApi, portfolioExposureApi, savedPortfoliosApi } from "@/lib/api";
import {
  addPosition, createEmptyPortfolio, isReadyToAnalyze, removePosition, setWeight,
  weightSum, MAX_LAB_POSITIONS, type LabPortfolio,
} from "@/lib/portfolioLab";
import { usePlusTheme, PLUS_CATEGORICAL } from "@/lib/plusTheme";
import DemoBadge from "@/components/plus/DemoBadge";
import ReturnHistogram from "@/components/plus/ReturnHistogram";
import InfoTooltip from "@/components/plus/InfoTooltip";
import InterpretPanel from "@/components/plus/InterpretPanel";
import { DropdownPortal } from "@/components/ui/DropdownPortal";

// Retornos mensuales derivados de la serie YA real que devuelve el backend
// (result.twrr.index / benchmarks[...].index) — no son datos inventados,
// son el mismo índice normalizado real, solo re-expresado como variación
// mes a mes para alimentar el histograma. Serie con menos de 2 puntos no
// produce retornos (se maneja en ReturnHistogram).
function monthlyReturnsFromIndex(index: { value: number }[] | undefined): number[] {
  if (!index || index.length < 2) return [];
  const out: number[] = [];
  for (let i = 1; i < index.length; i++) {
    const prev = index[i - 1].value;
    if (prev) out.push(((index[i].value - prev) / prev) * 100);
  }
  return out;
}

const ACCENT = "#00e887";
const SPY_COLOR = "#6EA8FE";
const BLEND_COLOR = "#F0B429";
const GREEN = "#22c55e";
const RED = "#ef4444";
const DEBOUNCE_MS = 350;

type Period = "1y" | "3y" | "5y" | "10y";
type RebalanceFrequency = "none" | "monthly" | "quarterly" | "annual";
type IndexPoint = { date: string; value: number };
type TwrrStats = {
  index?: IndexPoint[];
  cagr_pct: number | null;
  annualized_volatility_pct: number | null;
  maximum_drawdown_pct: number | null;
  sharpe_ratio: number | null;
  assumed_risk_free_rate_pct: number;
};
type BenchmarkResult = (TwrrStats & { status: "ok" }) | { status: "unavailable"; reason: string };
type StressTest =
  | { status: "ok"; label_es: string; label_en: string; start_date: string; end_date: string; return_pct: number; maximum_drawdown_pct: number | null }
  | { status: "unavailable"; reason: string; label_es: string; label_en: string };
type RiskProfile = {
  declared_risk_tolerance: string | null;
  cohort: "conservative" | "moderate" | "aggressive";
  typical_volatility_band_pct: { low: number; high: number };
  volatility_vs_profile: "lower_than_typical" | "typical" | "higher_than_typical" | null;
  note_es: string; note_en: string;
};
type SavedPortfolio = {
  portfolio_key: string;
  name: string;
  allocations: { ticker: string; weight_pct: number }[];
  initial_capital: number | null;
  monthly_contribution: number | null;
  period: Period | null;
  rebalance_frequency: RebalanceFrequency | null;
  created_at: string;
  updated_at: string;
};
type SimResponse = {
  status: "ok" | "unavailable";
  reason?: string;
  ticker?: string;
  twrr?: TwrrStats;
  money_weighted?: {
    series: IndexPoint[];
    total_contributed: number;
    final_value: number;
    total_growth_pct: number | null;
  };
  benchmarks?: { sp500: BenchmarkResult; classic_60_40: BenchmarkResult };
  stress_tests?: { covid_crash_2020: StressTest; bear_market_2022: StressTest };
  risk_profile?: RiskProfile;
};

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}
function pctColor(v: number | null | undefined): string {
  if (v === null || v === undefined) return "var(--muted)";
  return v >= 0 ? GREEN : RED;
}
function fmtMoney(v: number): string {
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

// Hasta 3 series normalizadas (cada una ya llega indexada ~100 en t0 desde
// el backend) sobre un eje temporal compartido por posición, no por fecha
// exacta — las 3 ventanas cubren el mismo [start,end], así que sus
// calendarios reales casi siempre coinciden (SPY/BND son líquidos, sin
// huecos). Líneas de 2.5px, extremos redondeados, etiqueta directa al
// final de cada línea en vez de leyenda aparte (dataviz: "identity never
// by color alone" — el texto lleva el nombre, el color solo refuerza).
// Interactivo (Diego, brief UX/financiero 2026-12-31, §2.C): crosshair +
// tooltip con fecha y valor exacto de cada serie al pasar el mouse. Todas
// las series comparten el mismo eje temporal (misma ventana [start,end] del
// backend) — se usa la serie con más puntos como referencia del eje X.
function ComparisonChart({ series, w, h }: { series: { label: string; color: string; values: number[]; dates?: string[] }[]; w: number; h: number }) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const usable = series.filter((s) => s.values.length >= 2);
  if (usable.length === 0) return null;
  const allValues = usable.flatMap((s) => s.values);
  const min = Math.min(...allValues);
  const max = Math.max(...allValues);
  const range = max - min || 1;
  const padTop = 18, padBottom = 4;
  const plotH = h - padTop - padBottom;
  const reference = usable.reduce((a, b) => (b.values.length > a.values.length ? b : a));

  function pathFor(values: number[]): { d: string; endY: number; pts: { x: number; y: number }[] } {
    const pts = values.map((v, i) => ({
      x: (i / (values.length - 1)) * w,
      y: padTop + plotH - ((v - min) / range) * plotH,
    }));
    let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) d += ` L${pts[i].x.toFixed(1)},${pts[i].y.toFixed(1)}`;
    return { d, endY: pts[pts.length - 1].y, pts };
  }

  const hoverIdx = hoverX === null ? null : Math.round((hoverX / w) * (reference.values.length - 1));

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" style={{ overflow: "visible" }}
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        setHoverX(Math.max(0, Math.min(w, ((e.clientX - rect.left) / rect.width) * w)));
      }}
      onMouseLeave={() => setHoverX(null)}
    >
      {/* Gridline recesiva en 100 (punto de partida normalizado) */}
      <line
        x1={0} x2={w}
        y1={padTop + plotH - ((100 - min) / range) * plotH}
        y2={padTop + plotH - ((100 - min) / range) * plotH}
        stroke="var(--border)" strokeWidth="1" strokeDasharray="3,4"
      />
      {usable.map((s) => {
        const { d, endY } = pathFor(s.values);
        return (
          <g key={s.label}>
            <path d={d} fill="none" stroke={s.color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            <text x={w + 6} y={endY + 3} fontSize="10" fontWeight={700} fill={s.color}>{s.label}</text>
          </g>
        );
      })}
      {hoverIdx !== null && (
        <g style={{ pointerEvents: "none" }}>
          <line x1={(hoverIdx / (reference.values.length - 1)) * w} x2={(hoverIdx / (reference.values.length - 1)) * w} y1={0} y2={plotH} stroke="var(--sub)" strokeWidth="1" strokeDasharray="2,3" />
          <rect x={Math.min((hoverIdx / (reference.values.length - 1)) * w + 8, w - 150)} y={2} width={150} height={16 + usable.length * 13} rx={6} fill="var(--card)" stroke="var(--border-s)" strokeWidth={1} />
          <text x={Math.min((hoverIdx / (reference.values.length - 1)) * w + 14, w - 144)} y={13} fontSize="9" fontWeight={700} fill="var(--sub)">
            {reference.dates?.[hoverIdx] ?? ""}
          </text>
          {usable.map((s, si) => {
            const idx = Math.round((hoverIdx / (reference.values.length - 1)) * (s.values.length - 1));
            return (
              <text key={s.label} x={Math.min((hoverIdx / (reference.values.length - 1)) * w + 14, w - 144)} y={27 + si * 13} fontSize="9.5" fontWeight={700} fill={s.color}>
                {s.label}: {s.values[idx]?.toFixed(1)}
              </text>
            );
          })}
        </g>
      )}
    </svg>
  );
}

function _linePath(values: number[], w: number, h: number): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const pts = values.map((v, i) => ({ x: (i / (values.length - 1)) * w, y: h - ((v - min) / range) * h }));
  let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += ` L${pts[i].x.toFixed(1)},${pts[i].y.toFixed(1)}`;
  return d;
}

// Campo de monto con separador de miles mientras se escribe (Diego,
// 2026-12-30: "$10,000" en vez de "10000") — guarda el número crudo en el
// estado del padre, solo el renderizado lleva coma.
function MoneyInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [focused, setFocused] = useState(false);
  const [raw, setRaw] = useState(String(value));
  const display = focused ? raw : value.toLocaleString("en-US");
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold" style={{ color: "var(--muted)" }}>$</span>
      <input
        type="text" inputMode="numeric" value={display}
        onFocus={() => { setFocused(true); setRaw(value ? String(value) : ""); }}
        onChange={(e) => {
          const digitsOnly = e.target.value.replace(/[^\d]/g, "");
          setRaw(digitsOnly);
          onChange(digitsOnly ? parseInt(digitsOnly, 10) : 0);
        }}
        onBlur={() => setFocused(false)}
        className="w-full pl-6 pr-3 py-2.5 rounded-xl text-sm font-semibold outline-none"
        style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
      />
    </div>
  );
}

function AddTickerSearch({ portfolio, onAdd }: { portfolio: LabPortfolio; onAdd: (ticker: string) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ symbol: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [debounceRef] = useState<{ current: ReturnType<typeof setTimeout> | null }>({ current: null });
  const anchorRef = useRef<HTMLDivElement>(null);

  function handleChange(v: string) {
    setQ(v);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (v.trim().length < 1) { setResults([]); return; }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      etfApi.search(v, 8, 0).then((res: { data: { results: { symbol: string; name: string }[] } }) => setResults(res.data.results ?? [])).catch(() => setResults([])).finally(() => setLoading(false));
    }, DEBOUNCE_MS);
  }

  if (portfolio.positions.length >= MAX_LAB_POSITIONS) {
    return <p className="text-[12px]" style={{ color: "var(--muted)" }}>{t("plus.simulator.maxPositionsReached", { max: MAX_LAB_POSITIONS })}</p>;
  }

  return (
    <div className="relative">
      <div ref={anchorRef} className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
        <input
          value={q}
          onChange={(e) => handleChange(e.target.value)}
          placeholder={t("plus.simulator.addEtfPlaceholder")}
          className="w-full bg-transparent text-sm outline-none"
          style={{ color: "var(--text)" }}
        />
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: "var(--muted)" }} />}
      </div>
      <DropdownPortal
        anchorRef={anchorRef}
        open={results.length > 0}
        onClose={() => setResults([])}
        panelStyle={{ background: "var(--card)", border: "1px solid var(--border)" }}
      >
        {results.map((r) => (
          <button
            key={r.symbol}
            onClick={() => { onAdd(r.symbol); setQ(""); setResults([]); }}
            disabled={portfolio.positions.some((p) => p.ticker === r.symbol.toUpperCase())}
            className="w-full text-left px-3 py-2 flex items-center gap-2 disabled:opacity-40"
            style={{ borderBottom: "1px solid var(--border)" }}
          >
            <StockAvatar ticker={r.symbol} px={22} />
            <span className="text-sm font-bold" style={{ color: "var(--text)" }}>{r.symbol}</span>
            <span className="text-[12px] truncate" style={{ color: "var(--sub)" }}>{r.name}</span>
          </button>
        ))}
      </DropdownPortal>
    </div>
  );
}

const DONUT_PALETTE = [ACCENT, "#8FD7C4", SPY_COLOR, BLEND_COLOR, "#F87171", "#C084FC", "#FB923C", "#34D399", "#F472B6", "#60A5FA"];

// Vista previa de la asignación en vivo, mientras el usuario arma la
// estrategia — refuerza visualmente "esto es TU mezcla", antes de correr
// nada. Conic-gradient puro, sin librería de gráficos.
function AllocationDonut({ portfolio }: { portfolio: LabPortfolio }) {
  if (portfolio.positions.length === 0) return null;
  let acc = 0;
  const stops: string[] = [];
  portfolio.positions.forEach((p, i) => {
    const start = acc;
    acc += p.weightPct;
    stops.push(`${DONUT_PALETTE[i % DONUT_PALETTE.length]} ${start}% ${acc}%`);
  });
  if (acc < 100) stops.push(`var(--border) ${acc}% 100%`);
  return (
    <div className="flex items-center gap-4 mb-3">
      <div
        className="w-16 h-16 rounded-full shrink-0"
        style={{ background: `conic-gradient(${stops.join(", ")})`, boxShadow: "0 0 0 6px var(--bg) inset" }}
      />
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {portfolio.positions.map((p, i) => (
          <span key={p.ticker} className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: "var(--sub)" }}>
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: DONUT_PALETTE[i % DONUT_PALETTE.length] }} />
            {p.ticker} · {p.weightPct.toFixed(0)}%
          </span>
        ))}
      </div>
    </div>
  );
}

function WeightRow({ position, color, onWeightChange, onRemove }: { position: { ticker: string; weightPct: number }; color: string; onWeightChange: (w: number) => void; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <StockAvatar ticker={position.ticker} px={28} />
      <span className="text-sm font-bold w-16 shrink-0" style={{ color: "var(--text)" }}>{position.ticker}</span>
      <input
        type="range" min={0} max={100} step={0.5} value={position.weightPct}
        onChange={(e) => onWeightChange(parseFloat(e.target.value))}
        className="flex-1"
        style={{ accentColor: color }}
      />
      <span className="text-sm font-semibold w-14 text-right shrink-0" style={{ color }}>{position.weightPct.toFixed(1)}%</span>
      <button onClick={onRemove} aria-label="remove">
        <Trash2 className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />
      </button>
    </div>
  );
}

function StatCard({ label, value, color, explanation, vsLabel, vsBetter, big }: {
  label: string; value: string; color: string; explanation: string; vsLabel?: string; vsBetter?: boolean | null; big?: boolean;
}) {
  return (
    <RaisedTile tint={ACCENT}>
      <div className="flex items-center gap-1 mb-1">
        <p className="text-[10px] font-semibold uppercase" style={{ color: "var(--muted)" }}>{label}</p>
        <InfoTooltip text={explanation} />
      </div>
      <p className={big ? "text-2xl font-black mb-1" : "text-lg font-black mb-1"} style={{ color }}>{value}</p>
      {vsLabel && vsBetter !== null && vsBetter !== undefined && (
        <p className="text-[10px] font-bold flex items-center gap-1" style={{ color: vsBetter ? GREEN : RED }}>
          {vsBetter ? <TrendingUp className="w-2.5 h-2.5" /> : <TrendingDown className="w-2.5 h-2.5" />} {vsLabel}
        </p>
      )}
    </RaisedTile>
  );
}

function RiskProfileCallout({ riskProfile, t }: { riskProfile: RiskProfile; t: (k: string, o?: any) => string }) {
  const statusColor = riskProfile.volatility_vs_profile === "higher_than_typical" ? "#F0B429"
    : riskProfile.volatility_vs_profile === "lower_than_typical" ? SPY_COLOR
    : GREEN;
  const statusLabel = riskProfile.volatility_vs_profile
    ? t(`plus.simulator.riskProfile.status.${riskProfile.volatility_vs_profile}`)
    : t("plus.simulator.riskProfile.status.unknown");
  return (
    <GlowCard tint={statusColor} className="mb-4">
      <div className="flex items-start gap-2.5">
        <IconSquare color={statusColor} size={30}><ShieldAlert className="w-3.5 h-3.5" style={{ color: statusColor }} /></IconSquare>
        <div className="flex-1">
          <p className="font-extrabold text-sm mb-1" style={{ color: "var(--text)" }}>
            {t("plus.simulator.riskProfile.title", { cohort: t(`plus.simulator.riskProfile.cohort.${riskProfile.cohort}`) })}
          </p>
          <p className="text-[12.5px] mb-1.5" style={{ color: statusColor, fontWeight: 700 }}>{statusLabel}</p>
          <p className="text-[12px] leading-relaxed mb-2" style={{ color: "var(--sub)" }}>
            {t("plus.simulator.riskProfile.bandText", { low: riskProfile.typical_volatility_band_pct.low, high: riskProfile.typical_volatility_band_pct.high })}
          </p>
          <p className="text-[10.5px] leading-relaxed" style={{ color: "var(--dim)" }}>{riskProfile.note_es}</p>
        </div>
      </div>
    </GlowCard>
  );
}

function StressTestCard({ test, t }: { test: StressTest; t: (k: string, o?: any) => string }) {
  if (test.status !== "ok") {
    return (
      <RaisedTile tint="var(--border)">
        <p className="text-[11px] font-bold mb-1" style={{ color: "var(--sub)" }}>{test.label_es}</p>
        <p className="text-[10.5px]" style={{ color: "var(--dim)" }}>{t("plus.simulator.stressTests.unavailable")}</p>
      </RaisedTile>
    );
  }
  return (
    <RaisedTile tint={RED}>
      <p className="text-[11px] font-bold mb-1.5" style={{ color: "var(--text)" }}>{test.label_es}</p>
      <div className="flex items-baseline gap-3 mb-1">
        <span className="text-xl font-black" style={{ color: pctColor(test.return_pct) }}>{fmtPct(test.return_pct, 1)}</span>
        {test.maximum_drawdown_pct !== null && (
          <span className="text-[11px] font-semibold" style={{ color: "var(--dim)" }}>
            {t("plus.simulator.stressTests.maxDrawdown", { pct: Math.abs(test.maximum_drawdown_pct).toFixed(1) })}
          </span>
        )}
      </div>
      <p className="text-[10px]" style={{ color: "var(--muted)" }}>{test.start_date} → {test.end_date}</p>
    </RaisedTile>
  );
}

// Síntesis narrativa — generada en el cliente a partir de los números ya
// calculados (nunca un texto de un LLM): comparar la estrategia del
// usuario contra sus propios benchmarks y su propio perfil es exactamente
// el tipo de lectura personalizada que una IA genérica no puede dar sin
// estos datos reales.
function buildNarrative(result: SimResponse, t: (k: string, o?: any) => string): string[] {
  const lines: string[] = [];
  const twrr = result.twrr;
  const sp500 = result.benchmarks?.sp500;
  if (twrr?.cagr_pct != null && sp500?.status === "ok" && sp500.cagr_pct != null) {
    const diff = twrr.cagr_pct - sp500.cagr_pct;
    lines.push(
      diff >= 0
        ? t("plus.simulator.narrative.beatSp500", { diff: Math.abs(diff).toFixed(1) })
        : t("plus.simulator.narrative.behindSp500", { diff: Math.abs(diff).toFixed(1) })
    );
  }
  if (twrr?.annualized_volatility_pct != null && sp500?.status === "ok" && sp500.annualized_volatility_pct != null) {
    const diff = twrr.annualized_volatility_pct - sp500.annualized_volatility_pct;
    if (Math.abs(diff) > 1) {
      lines.push(diff > 0
        ? t("plus.simulator.narrative.moreVolatileThanSp500", { diff: Math.abs(diff).toFixed(1) })
        : t("plus.simulator.narrative.lessVolatileThanSp500", { diff: Math.abs(diff).toFixed(1) }));
    }
  }
  const bear = result.stress_tests?.bear_market_2022;
  if (bear?.status === "ok") {
    lines.push(t("plus.simulator.narrative.bearMarketFact", { pct: Math.abs(bear.return_pct).toFixed(1) }));
  }
  if (result.risk_profile?.volatility_vs_profile === "higher_than_typical") {
    lines.push(t("plus.simulator.narrative.riskAboveProfile"));
  }
  return lines;
}

export default function PortfolioSimulatorPage() {
  const router = useRouter();
  const { t } = useTranslation();
  const plusThemeStyle = usePlusTheme();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [portfolio, setPortfolio] = useState<LabPortfolio>(() => createEmptyPortfolio("Estrategia"));
  const [initialCapital, setInitialCapital] = useState(10000);
  const [monthlyContribution, setMonthlyContribution] = useState(0);
  const [period, setPeriod] = useState<Period>("5y");
  const [rebalanceFrequency, setRebalanceFrequency] = useState<RebalanceFrequency>("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimResponse | null>(null);

  // Fase 2 (2027-01-01) — portafolios hipotéticos guardables. `loadedKey`
  // es null mientras se edita una estrategia nueva/sin guardar; al cargar
  // un guardado, "Guardar" actualiza ese registro en vez de crear uno
  // nuevo. Nunca toca el portafolio real del usuario.
  const [savedPortfolios, setSavedPortfolios] = useState<SavedPortfolio[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [realPortfolioBusy, setRealPortfolioBusy] = useState(false);

  // Fase 6 (2027-01-01) — comparación lado a lado de 2 portafolios
  // guardados. Reutiliza strategySimulation sin cambios (cada portafolio
  // corre su propia simulación independiente, mismo motor que "Correr
  // simulación" arriba) — ningún cálculo nuevo, ninguna persistencia
  // nueva: la arquitectura de Fase 1 ya soportaba esto sin rediseño.
  const [compareAKey, setCompareAKey] = useState<string>("");
  const [compareBKey, setCompareBKey] = useState<string>("");
  const [compareAResult, setCompareAResult] = useState<SimResponse | null>(null);
  const [compareBResult, setCompareBResult] = useState<SimResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const ready = isReadyToAnalyze(portfolio) && initialCapital > 0;

  useEffect(() => {
    savedPortfoliosApi.list()
      .then((res) => setSavedPortfolios(res.data))
      .catch(() => {})
      .finally(() => setSavedLoading(false));
  }, []);

  function loadSavedPortfolio(sp: SavedPortfolio) {
    setPortfolio({
      id: sp.portfolio_key,
      name: sp.name,
      positions: sp.allocations.map((a) => ({ ticker: a.ticker, weightPct: a.weight_pct })),
    });
    if (sp.initial_capital != null) setInitialCapital(sp.initial_capital);
    if (sp.monthly_contribution != null) setMonthlyContribution(sp.monthly_contribution);
    if (sp.period) setPeriod(sp.period);
    if (sp.rebalance_frequency) setRebalanceFrequency(sp.rebalance_frequency);
    setLoadedKey(sp.portfolio_key);
    setResult(null);
    setSaveError(null);
  }

  async function saveCurrentStrategy(asNew: boolean) {
    if (!ready) return;
    setSaveBusy(true);
    setSaveError(null);
    const name = portfolio.name.trim() || "Mi estrategia";
    const body = {
      name,
      allocations: portfolio.positions.map((p) => ({ ticker: p.ticker, weight_pct: p.weightPct })),
      initial_capital: initialCapital,
      monthly_contribution: monthlyContribution,
      period,
      rebalance_frequency: rebalanceFrequency,
    };
    try {
      if (loadedKey && !asNew) {
        const res = await savedPortfoliosApi.update(loadedKey, body);
        setSavedPortfolios((prev) => prev.map((sp) => (sp.portfolio_key === loadedKey ? res.data : sp)));
      } else {
        const res = await savedPortfoliosApi.create(body);
        setSavedPortfolios((prev) => [res.data, ...prev]);
        setLoadedKey(res.data.portfolio_key);
      }
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setSaveError(detail || "No se pudo guardar el portafolio. Intenta de nuevo.");
    } finally {
      setSaveBusy(false);
    }
  }

  async function duplicateSavedPortfolio(key: string) {
    try {
      const res = await savedPortfoliosApi.duplicate(key);
      setSavedPortfolios((prev) => [res.data, ...prev]);
    } catch {
      setSaveError("No se pudo duplicar el portafolio guardado.");
    }
  }

  async function deleteSavedPortfolio(key: string) {
    try {
      await savedPortfoliosApi.remove(key);
      setSavedPortfolios((prev) => prev.filter((sp) => sp.portfolio_key !== key));
      if (loadedKey === key) setLoadedKey(null);
    } catch {
      setSaveError("No se pudo eliminar el portafolio guardado.");
    }
  }

  // "Empezar desde mi portafolio real" — lee las posiciones ya calculadas
  // por Portfolio X-Ray (mismo endpoint, ningún cálculo nuevo) y las copia
  // a una canasta editable en memoria. Nunca escribe en user_portfolio ni
  // en ningún portafolio guardado — es solo un punto de partida.
  async function startFromRealPortfolio() {
    setRealPortfolioBusy(true);
    setSaveError(null);
    try {
      const res = await portfolioExposureApi.getCorrelation();
      const real = (res.data?.positions ?? [])
        .filter((p: { verifiable: boolean; weight_pct: number | null }) => p.verifiable && p.weight_pct != null)
        .sort((a: { weight_pct: number }, b: { weight_pct: number }) => b.weight_pct - a.weight_pct)
        .slice(0, MAX_LAB_POSITIONS);
      if (real.length === 0) {
        setSaveError("No encontramos posiciones verificables en tu portafolio real todavía.");
        return;
      }
      const total = real.reduce((s: number, p: { weight_pct: number }) => s + p.weight_pct, 0);
      const rescaled: { ticker: string; weightPct: number }[] = real.map((p: { ticker: string; weight_pct: number }) => ({
        ticker: p.ticker,
        weightPct: Math.round((p.weight_pct / total) * 100 * 10) / 10,
      }));
      const drift = Math.round((100 - rescaled.reduce((s: number, p: { weightPct: number }) => s + p.weightPct, 0)) * 10) / 10;
      if (drift !== 0) {
        let largest = 0;
        for (let i = 1; i < rescaled.length; i++) if (rescaled[i].weightPct > rescaled[largest].weightPct) largest = i;
        rescaled[largest].weightPct = Math.round((rescaled[largest].weightPct + drift) * 10) / 10;
      }
      setPortfolio({ id: `from-real-${Date.now()}`, name: "Desde mi portafolio real", positions: rescaled });
      setLoadedKey(null);
      setResult(null);
    } catch {
      setSaveError("No se pudo cargar tu portafolio real. Intenta de nuevo.");
    } finally {
      setRealPortfolioBusy(false);
    }
  }

  // §2.A — explicación contextual que se actualiza sola al cambiar activos/
  // ponderaciones, sin agregar ningún paso al flujo existente.
  const strategyExplanation = useMemo(() => {
    if (portfolio.positions.length === 0) return null;
    const list = portfolio.positions.map((p) => `${p.weightPct.toFixed(0)}% ${p.ticker}`).join(", ");
    return t("plus.simulator.strategyExplanation", { list });
  }, [portfolio, t]);

  async function runSimulation() {
    if (!ready) return;
    setLoading(true);
    setError(null);
    setResult(null);
    const allocations: Record<string, number> = {};
    portfolio.positions.forEach((p) => { allocations[p.ticker] = p.weightPct; });
    try {
      let res = await portfolioExposureApi.strategySimulation(allocations, initialCapital, monthlyContribution, period, rebalanceFrequency);
      // "unavailable" is a 200, not an HTTP error — getWithRetry/postWithRetry
      // never see it, so a single silent retry here covers a transient FMP
      // hiccup before the user sees any failure state at all (Diego,
      // 2026-12-30: "jamás jamás jamás fallen").
      if (res.data?.status === "unavailable") {
        res = await portfolioExposureApi.strategySimulation(allocations, initialCapital, monthlyContribution, period, rebalanceFrequency);
      }
      setResult(res.data);
    } catch {
      setError(t("plus.simulator.error"));
    } finally {
      setLoading(false);
    }
  }

  async function simulateSavedPortfolio(sp: SavedPortfolio): Promise<SimResponse> {
    const allocations: Record<string, number> = {};
    sp.allocations.forEach((a) => { allocations[a.ticker] = a.weight_pct; });
    const cap = sp.initial_capital ?? 10000;
    const contrib = sp.monthly_contribution ?? 0;
    const per = sp.period ?? "5y";
    const reb = sp.rebalance_frequency ?? "none";
    let res = await portfolioExposureApi.strategySimulation(allocations, cap, contrib, per, reb);
    if (res.data?.status === "unavailable") {
      res = await portfolioExposureApi.strategySimulation(allocations, cap, contrib, per, reb);
    }
    return res.data;
  }

  async function runComparison() {
    const a = savedPortfolios.find((sp) => sp.portfolio_key === compareAKey);
    const b = savedPortfolios.find((sp) => sp.portfolio_key === compareBKey);
    if (!a || !b) return;
    setCompareLoading(true);
    setCompareError(null);
    setCompareAResult(null);
    setCompareBResult(null);
    try {
      const [resA, resB] = await Promise.all([simulateSavedPortfolio(a), simulateSavedPortfolio(b)]);
      setCompareAResult(resA);
      setCompareBResult(resB);
    } catch {
      setCompareError("No se pudo comparar estos portafolios. Intenta de nuevo.");
    } finally {
      setCompareLoading(false);
    }
  }

  const moneyChartPath = useMemo(() => {
    if (!result?.money_weighted?.series?.length) return null;
    return _linePath(result.money_weighted.series.map((r) => r.value), 1000, 160);
  }, [result]);

  const comparisonSeries = useMemo(() => {
    if (!result?.twrr?.index) return [];
    const series: { label: string; color: string; values: number[]; dates: string[] }[] = [
      { label: t("plus.simulator.chart.yourStrategy"), color: ACCENT, values: result.twrr.index.map((p) => p.value), dates: result.twrr.index.map((p) => p.date) },
    ];
    const sp500 = result.benchmarks?.sp500;
    if (sp500?.status === "ok" && sp500.index) series.push({ label: "S&P 500", color: SPY_COLOR, values: sp500.index.map((p) => p.value), dates: sp500.index.map((p) => p.date) });
    const blend = result.benchmarks?.classic_60_40;
    if (blend?.status === "ok" && blend.index) series.push({ label: "60/40", color: BLEND_COLOR, values: blend.index.map((p) => p.value), dates: blend.index.map((p) => p.date) });
    return series;
  }, [result, t]);

  const narrative = useMemo(() => (result?.status === "ok" ? buildNarrative(result, t) : []), [result, t]);

  // Histogramas de distribución mensual — derivados de las MISMAS series
  // reales ya traídas para la comparación de arriba (no una llamada nueva,
  // no datos inventados). "Tu estrategia" siempre entra si hay índice; los
  // benchmarks solo si el backend los marcó "ok".
  const histogramSeries = useMemo(() => {
    if (!result?.twrr?.index) return [];
    const out: { label: string; color: string; returns: number[] }[] = [
      { label: t("plus.simulator.chart.yourStrategy"), color: ACCENT, returns: monthlyReturnsFromIndex(result.twrr.index) },
    ];
    const sp500 = result.benchmarks?.sp500;
    if (sp500?.status === "ok" && sp500.index) out.push({ label: "S&P 500", color: PLUS_CATEGORICAL[0], returns: monthlyReturnsFromIndex(sp500.index) });
    const blend = result.benchmarks?.classic_60_40;
    if (blend?.status === "ok" && blend.index) out.push({ label: "60/40", color: PLUS_CATEGORICAL[1], returns: monthlyReturnsFromIndex(blend.index) });
    return out;
  }, [result, t]);

  return (
    <div className="flex h-screen overflow-hidden" style={plusThemeStyle}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <div className="max-w-3xl mx-auto px-4 py-6">
            <button onClick={() => router.push("/etf")} className="flex items-center gap-1.5 text-[12px] mb-3" style={{ color: "var(--muted)" }}>
              <ArrowLeft className="w-3.5 h-3.5" /> {t("etf.explorer.title")}
            </button>
            <Eyebrow color={ACCENT}>{t("plus.simulator.eyebrow")}</Eyebrow>
            <h1 className="text-[26px] sm:text-3xl font-black mb-1.5 tracking-tight" style={{ color: "var(--text)" }}>{t("plus.simulator.title")}</h1>
            <p className="text-[13.5px] leading-relaxed mb-6 max-w-xl" style={{ color: "var(--sub)" }}>{t("plus.simulator.subtitle")}</p>

            {/* Mis portafolios guardados — Fase 2 (2027-01-01). Lista plana,
                sin carpetas ni etiquetas, tope de 10 (MAX_SAVED_PORTFOLIOS en
                el backend) — decisión deliberada de no sobre-construir esto. */}
            {(savedPortfolios.length > 0 || savedLoading) && (
              <GlowCard tint={ACCENT} className="mb-4">
                <div className="flex items-center gap-2 mb-2.5">
                  <IconSquare color={ACCENT} size={26}><FolderOpen className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                  <p className="font-extrabold text-[13px]" style={{ color: "var(--text)" }}>Mis portafolios guardados</p>
                  <span className="text-[11px]" style={{ color: "var(--muted)" }}>({savedPortfolios.length}/10)</span>
                </div>
                {savedLoading ? (
                  <p className="text-[11.5px]" style={{ color: "var(--muted)" }}>Cargando…</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {savedPortfolios.map((sp) => {
                      const active = loadedKey === sp.portfolio_key;
                      return (
                        <div
                          key={sp.portfolio_key}
                          className="flex items-center gap-1.5 rounded-xl pl-2.5 pr-1.5 py-1.5"
                          style={{ background: active ? `${ACCENT}1F` : "var(--raised)", border: `1px solid ${active ? ACCENT : "var(--border)"}` }}
                        >
                          <button
                            onClick={() => loadSavedPortfolio(sp)}
                            className="text-[12px] font-bold"
                            style={{ color: active ? ACCENT : "var(--text)" }}
                          >
                            {sp.name}
                          </button>
                          <button onClick={() => duplicateSavedPortfolio(sp.portfolio_key)} aria-label="Duplicar" title="Duplicar">
                            <Copy className="w-3 h-3" style={{ color: "var(--muted)" }} />
                          </button>
                          <button onClick={() => deleteSavedPortfolio(sp.portfolio_key)} aria-label="Eliminar" title="Eliminar">
                            <Trash2 className="w-3 h-3" style={{ color: "var(--muted)" }} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </GlowCard>
            )}

            {/* Comparar portafolios guardados — Fase 6 (2027-01-01). Solo
                visible con 2+ guardados (nunca se compara uno consigo
                mismo). Cada lado corre su propia strategySimulation con
                sus propios parámetros guardados — no una comparación
                inventada. */}
            {savedPortfolios.length >= 2 && (
              <GlowCard tint={ACCENT} className="mb-4">
                <div className="flex items-center gap-2 mb-3">
                  <IconSquare color={ACCENT} size={26}><GitCompare className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                  <p className="font-extrabold text-[13px]" style={{ color: "var(--text)" }}>Comparar portafolios guardados</p>
                </div>
                <div className="grid grid-cols-2 gap-3 mb-3">
                  <select
                    value={compareAKey}
                    onChange={(e) => setCompareAKey(e.target.value)}
                    className="w-full rounded-lg px-3 py-2 text-[12.5px]"
                    style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
                  >
                    <option value="">Portafolio A…</option>
                    {savedPortfolios.map((sp) => <option key={sp.portfolio_key} value={sp.portfolio_key}>{sp.name}</option>)}
                  </select>
                  <select
                    value={compareBKey}
                    onChange={(e) => setCompareBKey(e.target.value)}
                    className="w-full rounded-lg px-3 py-2 text-[12.5px]"
                    style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
                  >
                    <option value="">Portafolio B…</option>
                    {savedPortfolios.map((sp) => <option key={sp.portfolio_key} value={sp.portfolio_key}>{sp.name}</option>)}
                  </select>
                </div>
                <button
                  onClick={runComparison}
                  disabled={!compareAKey || !compareBKey || compareAKey === compareBKey || compareLoading}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11.5px] font-bold disabled:opacity-40"
                  style={{ background: ACCENT, color: "#06120D" }}
                >
                  {compareLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitCompare className="w-3.5 h-3.5" />}
                  Comparar
                </button>
                {compareAKey && compareBKey && compareAKey === compareBKey && (
                  <p className="text-[11px] mt-2" style={{ color: "var(--muted)" }}>Elige dos portafolios distintos para compararlos.</p>
                )}
                {compareError && (
                  <p className="text-[11px] mt-2 flex items-center gap-1.5" style={{ color: RED }}>
                    <AlertTriangle className="w-3 h-3 shrink-0" /> {compareError}
                  </p>
                )}
                {compareAResult && compareBResult && (() => {
                  const aName = savedPortfolios.find((sp) => sp.portfolio_key === compareAKey)?.name ?? "A";
                  const bName = savedPortfolios.find((sp) => sp.portfolio_key === compareBKey)?.name ?? "B";
                  const rows: { label: string; a: string; b: string; aVal: number | null; bVal: number | null; higherIsBetter: boolean }[] = [
                    { label: "CAGR", a: fmtPct(compareAResult.twrr?.cagr_pct), b: fmtPct(compareBResult.twrr?.cagr_pct), aVal: compareAResult.twrr?.cagr_pct ?? null, bVal: compareBResult.twrr?.cagr_pct ?? null, higherIsBetter: true },
                    { label: "Volatilidad anualizada", a: fmtPct(compareAResult.twrr?.annualized_volatility_pct), b: fmtPct(compareBResult.twrr?.annualized_volatility_pct), aVal: compareAResult.twrr?.annualized_volatility_pct ?? null, bVal: compareBResult.twrr?.annualized_volatility_pct ?? null, higherIsBetter: false },
                    { label: "Máxima caída", a: fmtPct(compareAResult.twrr?.maximum_drawdown_pct), b: fmtPct(compareBResult.twrr?.maximum_drawdown_pct), aVal: compareAResult.twrr?.maximum_drawdown_pct ?? null, bVal: compareBResult.twrr?.maximum_drawdown_pct ?? null, higherIsBetter: true },
                    { label: "Sharpe", a: compareAResult.twrr?.sharpe_ratio != null ? compareAResult.twrr.sharpe_ratio.toFixed(2) : "—", b: compareBResult.twrr?.sharpe_ratio != null ? compareBResult.twrr.sharpe_ratio.toFixed(2) : "—", aVal: compareAResult.twrr?.sharpe_ratio ?? null, bVal: compareBResult.twrr?.sharpe_ratio ?? null, higherIsBetter: true },
                    { label: "Valor final", a: compareAResult.money_weighted ? fmtMoney(compareAResult.money_weighted.final_value) : "—", b: compareBResult.money_weighted ? fmtMoney(compareBResult.money_weighted.final_value) : "—", aVal: compareAResult.money_weighted?.final_value ?? null, bVal: compareBResult.money_weighted?.final_value ?? null, higherIsBetter: true },
                    { label: "Crecimiento total", a: fmtPct(compareAResult.money_weighted?.total_growth_pct, 1), b: fmtPct(compareBResult.money_weighted?.total_growth_pct, 1), aVal: compareAResult.money_weighted?.total_growth_pct ?? null, bVal: compareBResult.money_weighted?.total_growth_pct ?? null, higherIsBetter: true },
                  ];
                  return (
                    <div className="mt-4">
                      {(compareAResult.status === "unavailable" || compareBResult.status === "unavailable") && (
                        <p className="text-[11px] mb-3" style={{ color: "var(--muted)" }}>Uno de los dos portafolios no pudo simularse con datos suficientes — los valores faltantes se muestran como "—".</p>
                      )}
                      <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-2 items-center">
                        <div />
                        <p className="text-[11px] font-bold text-center truncate max-w-[100px]" style={{ color: "var(--text)" }}>{aName}</p>
                        <p className="text-[11px] font-bold text-center truncate max-w-[100px]" style={{ color: "var(--text)" }}>{bName}</p>
                        {rows.map((r) => {
                          const aBetter = r.aVal != null && r.bVal != null && (r.higherIsBetter ? r.aVal > r.bVal : r.aVal < r.bVal);
                          const bBetter = r.aVal != null && r.bVal != null && (r.higherIsBetter ? r.bVal > r.aVal : r.bVal < r.aVal);
                          return (
                            <Fragment key={r.label}>
                              <p className="text-[11.5px]" style={{ color: "var(--sub)" }}>{r.label}</p>
                              <p className="text-[12.5px] font-bold text-center" style={{ color: aBetter ? GREEN : "var(--text)" }}>{r.a}</p>
                              <p className="text-[12.5px] font-bold text-center" style={{ color: bBetter ? GREEN : "var(--text)" }}>{r.b}</p>
                            </Fragment>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </GlowCard>
            )}

            {/* Strategy Builder */}
            <GlowCard tint={ACCENT} strong className="mb-4">
              <div className="flex items-center gap-2 mb-3">
                <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                <input
                  value={portfolio.name}
                  onChange={(e) => setPortfolio((prev) => ({ ...prev, name: e.target.value.slice(0, 50) }))}
                  placeholder="Nombre de tu estrategia"
                  className="flex-1 bg-transparent text-sm font-bold outline-none"
                  style={{ color: "var(--text)" }}
                />
                <button
                  onClick={startFromRealPortfolio}
                  disabled={realPortfolioBusy}
                  className="flex items-center gap-1.5 text-[11px] font-bold shrink-0 disabled:opacity-50"
                  style={{ color: "var(--muted)" }}
                  title="Empezar desde mi portafolio real"
                >
                  {realPortfolioBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wallet className="w-3 h-3" />}
                  Desde mi portafolio real
                </button>
              </div>
              {strategyExplanation && (
                <p className="text-[12px] leading-relaxed mb-3" style={{ color: "var(--sub)" }}>{strategyExplanation}</p>
              )}
              <AllocationDonut portfolio={portfolio} />
              <div className="space-y-1 mb-3">
                {portfolio.positions.map((p, i) => (
                  <WeightRow
                    key={p.ticker}
                    position={p}
                    color={DONUT_PALETTE[i % DONUT_PALETTE.length]}
                    onWeightChange={(w) => setPortfolio((prev) => setWeight(prev, p.ticker, w))}
                    onRemove={() => setPortfolio((prev) => removePosition(prev, p.ticker))}
                  />
                ))}
              </div>
              <AddTickerSearch portfolio={portfolio} onAdd={(ticker) => setPortfolio((prev) => addPosition(prev, ticker))} />
              {portfolio.positions.length > 0 && (
                <p className="text-[11px] mt-2" style={{ color: Math.abs(weightSum(portfolio) - 100) <= 0.5 ? "var(--muted)" : RED }}>
                  {t("plus.simulator.weightSum", { sum: weightSum(portfolio).toFixed(1) })}
                </p>
              )}

              <div className="flex items-center gap-2 mt-3 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
                <button
                  onClick={() => saveCurrentStrategy(false)}
                  disabled={!ready || saveBusy}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11.5px] font-bold disabled:opacity-40"
                  style={{ background: ACCENT, color: "#06120D" }}
                >
                  {saveBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {loadedKey ? "Guardar cambios" : "Guardar"}
                </button>
                {loadedKey && (
                  <button
                    onClick={() => saveCurrentStrategy(true)}
                    disabled={!ready || saveBusy}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[11.5px] font-bold disabled:opacity-40"
                    style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
                  >
                    <Copy className="w-3.5 h-3.5" /> Guardar como nueva
                  </button>
                )}
              </div>
              {saveError && (
                <p className="text-[11px] mt-2 flex items-center gap-1.5" style={{ color: RED }}>
                  <AlertTriangle className="w-3 h-3 shrink-0" /> {saveError}
                </p>
              )}
              {loadedKey && (
                <button
                  onClick={() => router.push(`/etf/xray?source=hypothetical&key=${loadedKey}`)}
                  className="w-full mt-3 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl"
                  style={{ background: "#020c06", border: "1px solid rgba(22,163,74,0.32)" }}
                >
                  <span className="flex items-center gap-1.5 text-[12px] font-bold" style={{ color: "#4ADE80" }}>
                    <Grid3x3 className="w-3.5 h-3.5" /> Analizar diversificación y riesgo →
                  </span>
                  <span className="text-[10.5px]" style={{ color: "#9CB3A3" }}>Portfolio X-Ray</span>
                </button>
              )}
            </GlowCard>

            {/* Investment configuration */}
            <GlowCard tint={ACCENT} className="mb-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>{t("plus.simulator.initialCapital")}</label>
                  <MoneyInput value={initialCapital} onChange={setInitialCapital} />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>{t("plus.simulator.monthlyContribution")}</label>
                  <MoneyInput value={monthlyContribution} onChange={setMonthlyContribution} />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>{t("plus.simulator.period")}</label>
                  <select
                    value={period} onChange={(e) => setPeriod(e.target.value as Period)}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold outline-none"
                    style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
                  >
                    {(["1y", "3y", "5y", "10y"] as Period[]).map((p) => (
                      <option key={p} value={p}>{t(`plus.simulator.periodOptions.${p}`)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>{t("plus.simulator.rebalanceFrequency")}</label>
                  <select
                    value={rebalanceFrequency} onChange={(e) => setRebalanceFrequency(e.target.value as RebalanceFrequency)}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold outline-none"
                    style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
                  >
                    {(["none", "monthly", "quarterly", "annual"] as RebalanceFrequency[]).map((f) => (
                      <option key={f} value={f}>{t(`plus.simulator.rebalanceOptions.${f}`)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <button
                onClick={runSimulation}
                disabled={!ready || loading}
                className="w-full mt-4 flex items-center justify-center gap-2 px-4 py-3 rounded-xl text-sm font-extrabold disabled:opacity-50"
                style={{ background: ACCENT, color: "#06120D" }}
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <LineChart className="w-4 h-4" />}
                {loading ? t("plus.simulator.running") : t("plus.simulator.run")}
              </button>
            </GlowCard>

            {error && (
              <GlowCard tint={RED} className="mb-4">
                <p className="text-[12px] flex items-center gap-2 mb-2" style={{ color: RED }}><AlertTriangle className="w-4 h-4 shrink-0" />{error}</p>
                <button onClick={runSimulation} disabled={loading} className="text-[12px] font-bold underline disabled:opacity-50" style={{ color: RED }}>
                  {t("plus.simulator.retry")}
                </button>
              </GlowCard>
            )}

            {result?.status === "unavailable" && (
              <GlowCard tint={RED} className="mb-4">
                <p className="text-[12px] flex items-center gap-2 mb-2" style={{ color: RED }}>
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {t(`plus.simulator.unavailableReason.${result.reason}`, { ticker: result.ticker, defaultValue: t("plus.simulator.unavailable") })}
                </p>
                <button onClick={runSimulation} disabled={loading} className="text-[12px] font-bold underline disabled:opacity-50" style={{ color: RED }}>
                  {t("plus.simulator.retry")}
                </button>
              </GlowCard>
            )}

            {result?.status === "ok" && result.money_weighted && result.twrr && (
              <>
                {/* Síntesis narrativa — lo primero que se lee, antes de los números sueltos */}
                {narrative.length > 0 && (
                  <GlowCard tint={ACCENT} strong className="mb-4">
                    <div className="flex items-center gap-2 mb-2.5">
                      <IconSquare color={ACCENT} size={28}><Sparkles className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                      <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>{t("plus.simulator.narrative.title")}</p>
                    </div>
                    <ul className="space-y-1.5 ml-10">
                      {narrative.map((line, i) => (
                        <li key={i} className="text-[12.5px] leading-relaxed list-disc" style={{ color: "var(--sub)" }}>{line}</li>
                      ))}
                    </ul>
                  </GlowCard>
                )}

                {/* §2.B — Resultados principales: Crecimiento / Riesgo / Peor
                    caída reciben prioridad visual, antes que cualquier otra
                    métrica (Diego, brief UX/financiero 2026-12-31). */}
                <GlowCard tint={ACCENT} strong className="mb-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>{t("plus.simulator.headline.title")}</p>
                  <div className="grid grid-cols-3 gap-2.5">
                    <StatCard
                      big
                      label={t("plus.simulator.headline.growth")}
                      value={fmtPct(result.money_weighted.total_growth_pct, 1)}
                      color={pctColor(result.money_weighted.total_growth_pct)}
                      explanation={t("plus.simulator.headline.growthExplain")}
                    />
                    <StatCard
                      big
                      label={t("plus.simulator.headline.risk")}
                      value={fmtPct(result.twrr.annualized_volatility_pct)}
                      color="var(--text)"
                      explanation={t("plus.simulator.explain.volatility")}
                    />
                    <StatCard
                      big
                      label={t("plus.simulator.headline.worstDrawdown")}
                      value={fmtPct(result.twrr.maximum_drawdown_pct)}
                      color={pctColor(result.twrr.maximum_drawdown_pct)}
                      explanation={t("plus.simulator.explain.maxDrawdown")}
                    />
                  </div>
                </GlowCard>

                <InterpretPanel title={t("plus.simulator.interpretPanel.title")} tint={ACCENT}>
                  {t("plus.simulator.interpretPanel.body")}
                </InterpretPanel>

                {/* Comparación vs. mercado */}
                {comparisonSeries.length > 1 && (
                  <GlowCard tint={ACCENT} className="mb-4">
                    <p className="text-[11px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--muted)" }}>{t("plus.simulator.chart.title")}</p>
                    <p className="text-[11px] mb-3" style={{ color: "var(--dim)" }}>{t("plus.simulator.chart.subtitle")}</p>
                    <div className="pr-16">
                      <ComparisonChart series={comparisonSeries} w={900} h={200} />
                    </div>
                  </GlowCard>
                )}

                {/* Métricas complementarias */}
                <GlowCard tint={ACCENT} className="mb-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>{t("plus.simulator.complementaryTitle")}</p>
                  <div className="grid grid-cols-2 gap-2.5 mb-3">
                    <StatCard
                      label={t("plus.simulator.cagr")}
                      value={fmtPct(result.twrr.cagr_pct)}
                      color={pctColor(result.twrr.cagr_pct)}
                      explanation={t("plus.simulator.explain.cagr")}
                      vsLabel={result.benchmarks?.sp500.status === "ok" && result.benchmarks.sp500.cagr_pct != null && result.twrr.cagr_pct != null
                        ? t("plus.simulator.vsSp500", { diff: Math.abs(result.twrr.cagr_pct - result.benchmarks.sp500.cagr_pct).toFixed(1) }) : undefined}
                      vsBetter={result.benchmarks?.sp500.status === "ok" && result.benchmarks.sp500.cagr_pct != null && result.twrr.cagr_pct != null
                        ? result.twrr.cagr_pct >= result.benchmarks.sp500.cagr_pct : null}
                    />
                    <StatCard
                      label={t("plus.simulator.volatility")}
                      value={fmtPct(result.twrr.annualized_volatility_pct)}
                      color="var(--text)"
                      explanation={t("plus.simulator.explain.volatility")}
                    />
                    <StatCard
                      label={t("plus.simulator.maxDrawdown")}
                      value={fmtPct(result.twrr.maximum_drawdown_pct)}
                      color={pctColor(result.twrr.maximum_drawdown_pct)}
                      explanation={t("plus.simulator.explain.maxDrawdown")}
                    />
                    <StatCard
                      label={t("plus.simulator.sharpe")}
                      value={result.twrr.sharpe_ratio != null ? result.twrr.sharpe_ratio.toFixed(2) : "—"}
                      color="var(--text)"
                      explanation={t("plus.simulator.explain.sharpe")}
                    />
                  </div>
                  {result.twrr.sharpe_ratio != null && (
                    <p className="text-[10.5px] leading-relaxed mt-1 flex items-start gap-1.5" style={{ color: "var(--dim)" }}>
                      <Info className="w-3 h-3 shrink-0 mt-0.5" />
                      {t("plus.simulator.sharpeAssumption", { rate: result.twrr.assumed_risk_free_rate_pct })}
                    </p>
                  )}
                  <p className="text-[10.5px] leading-relaxed mt-1" style={{ color: "var(--dim)" }}>{t("plus.simulator.twrrNote")}</p>
                </GlowCard>

                {result.risk_profile && <RiskProfileCallout riskProfile={result.risk_profile} t={t} />}

                {/* Pruebas de estrés — escenarios históricos reales */}
                {result.stress_tests && (
                  <GlowCard tint={RED} className="mb-4">
                    <p className="text-[11px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--muted)" }}>{t("plus.simulator.stressTests.title")}</p>
                    <p className="text-[11px] mb-3" style={{ color: "var(--dim)" }}>{t("plus.simulator.stressTests.subtitle")}</p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <StressTestCard test={result.stress_tests.covid_crash_2020} t={t} />
                      <StressTestCard test={result.stress_tests.bear_market_2022} t={t} />
                    </div>
                  </GlowCard>
                )}

                {/* Tu dinero real */}
                <GlowCard tint={ACCENT} className="mb-4">
                  <p className="text-[11px] font-bold uppercase tracking-wide mb-3" style={{ color: "var(--muted)" }}>{t("plus.simulator.resultTitle")}</p>
                  {moneyChartPath && (
                    <svg viewBox="0 0 1000 160" className="w-full h-auto mb-3" style={{ overflow: "visible" }}>
                      <path d={moneyChartPath} fill="none" stroke={ACCENT} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                  <div className="grid grid-cols-3 gap-2.5">
                    <RaisedTile tint={ACCENT}>
                      <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>{t("plus.simulator.finalValue")}</p>
                      <p className="text-lg font-black" style={{ color: "var(--text)" }}>{fmtMoney(result.money_weighted.final_value)}</p>
                    </RaisedTile>
                    <RaisedTile tint={ACCENT}>
                      <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>{t("plus.simulator.totalContributed")}</p>
                      <p className="text-lg font-black" style={{ color: "var(--text)" }}>{fmtMoney(result.money_weighted.total_contributed)}</p>
                    </RaisedTile>
                    <RaisedTile tint={ACCENT}>
                      <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>{t("plus.simulator.totalGrowth")}</p>
                      <p className="text-lg font-black" style={{ color: pctColor(result.money_weighted.total_growth_pct) }}>{fmtPct(result.money_weighted.total_growth_pct, 1)}</p>
                    </RaisedTile>
                  </div>
                  <p className="text-[10.5px] leading-relaxed mt-3" style={{ color: "var(--dim)" }}>{t("plus.simulator.moneyWeightedNote")}</p>
                </GlowCard>

                {/* Distribución de retornos mensuales — derivada de las series
                    reales ya traídas arriba, no datos de demostración. */}
                {histogramSeries.length > 0 && (
                  <GlowCard tint={ACCENT} className="mb-4">
                    <div className="flex items-center gap-2 mb-1">
                      <IconSquare color={ACCENT} size={28}><BarChart3 className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                      <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Distribución de retornos mensuales</p>
                    </div>
                    <p className="text-[11.5px] leading-relaxed mb-3 ml-10" style={{ color: "var(--dim)" }}>
                      {t("plus.simulator.histogramExplain")}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 ml-10">
                      {histogramSeries.map((s) => (
                        <ReturnHistogram key={s.label} label={s.label} color={s.color} monthlyReturnsPct={s.returns} />
                      ))}
                    </div>
                  </GlowCard>
                )}

                {/* Vista previa de Fase 4 — representa alcance todavía
                    pendiente de Strategy Lab (reinversión de dividendos);
                    no conectada a ningún cálculo nuevo, marcada
                    explícitamente como demostración. La comparación de
                    portafolios (la otra vista previa que vivía aquí) ya es
                    real — ver la tarjeta "Comparar portafolios guardados"
                    arriba, junto a "Mis portafolios guardados". */}
                <GlowCard tint={ACCENT} className="mb-4">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <IconSquare color={ACCENT} size={28}><Repeat className="w-3.5 h-3.5" style={{ color: ACCENT }} /></IconSquare>
                      <p className="font-extrabold text-sm" style={{ color: "var(--text)" }}>Reinversión de dividendos</p>
                    </div>
                    <DemoBadge text="Vista previa" />
                  </div>
                  <p className="text-[11.5px] leading-relaxed ml-10" style={{ color: "var(--dim)" }}>
                    Próximamente podrás elegir si los dividendos de cada activo se reinvierten automáticamente dentro de la simulación o se contabilizan aparte.
                  </p>
                </GlowCard>
              </>
            )}

            <p className="text-[10.5px] leading-relaxed mt-2" style={{ color: "var(--dim)" }}>{t("plus.simulator.disclaimer")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
