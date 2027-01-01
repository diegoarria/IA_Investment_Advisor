"use client";

// Nuvos Plus — panel contextual al seleccionar una celda de la matriz de
// correlación (2026-12-31, Diego: "quiero que el usuario pulse cualquier
// número de la matriz y comprenda qué significa"). Todo el contenido viene
// del backend (`correlation.py::build_correlation_insights`) — este
// componente solo lo presenta, nunca recalcula ni reinterpreta un
// coeficiente por su cuenta.
import { X } from "lucide-react";
import { PLUS_ACCENT } from "@/lib/plusTheme";
import StockAvatar from "@/components/StockAvatar";

export type PairInsight = {
  a: string;
  b: string;
  value: number | null;
  n_months: number;
  bucket: string;
  label: string;
  explanation: string;
  observation: string;
  portfolio_impact: string | null;
};

function nameFor(ticker: string, names: Record<string, string | null>): string {
  const n = names[ticker];
  return n ? `${ticker} (${n})` : ticker;
}

export default function CorrelationPairPanel({
  insight, names, period, considerations, onClose,
}: {
  insight: PairInsight;
  names: Record<string, string | null>;
  period: { start: string; end: string } | null;
  considerations: string;
  onClose: () => void;
}) {
  return (
    <div className="mb-4 rounded-xl p-4" style={{ border: "1px solid var(--border-s)", background: "var(--card)" }}>
      <div className="flex items-start justify-between mb-3">
        <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
          <StockAvatar ticker={insight.a} px={18} />
          {insight.a}
          <span>↔</span>
          <StockAvatar ticker={insight.b} px={18} />
          {insight.b}
        </p>
        <button onClick={onClose} aria-label="Cerrar" className="shrink-0" style={{ color: "var(--muted)" }}>
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--dim)" }}>Activos analizados</p>
          <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--text)" }}>
            {nameFor(insight.a, names)} y {nameFor(insight.b, names)} — correlación: <strong>{insight.value !== null ? insight.value.toFixed(2) : "—"}</strong>
            {period && <> · periodo: {period.start} a {period.end}</>} · {insight.n_months} {insight.n_months === 1 ? "mes" : "meses"} en común.
          </p>
        </div>

        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--dim)" }}>¿Qué significa?</p>
          <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
            <span className="font-bold" style={{ color: PLUS_ACCENT }}>{insight.label}.</span> {insight.explanation}
          </p>
        </div>

        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--dim)" }}>¿Qué observamos?</p>
          <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>{insight.observation}</p>
        </div>

        {insight.portfolio_impact && (
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--dim)" }}>¿Cómo afecta a tu portafolio?</p>
            <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>{insight.portfolio_impact}</p>
          </div>
        )}

        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: "var(--dim)" }}>Consideraciones</p>
          <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--dim)" }}>{considerations}</p>
        </div>
      </div>
    </div>
  );
}
