"use client";

// Nuvos Plus — correlación en caídas por par de activos + promedio.
// Definición estadística exacta: docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md § "Correlación en caídas".
//
// Refinamiento 2027-01-01 (Diego: "las barras deben representar
// correctamente el signo y magnitud... diferenciando claramente valores
// positivos y negativos"): antes, toda barra crecía desde la izquierda
// con el mismo color sin importar el signo — un -0.80 y un +0.80 se veían
// idénticos salvo por el número. Ahora la barra es DIVERGING: crece desde
// el centro, hacia la derecha en verde si es positivo, hacia la izquierda
// en rojo si es negativo — la misma convención de color que la matriz de
// correlación completa (CorrelationHeatmap.tsx).
//
// También 2027-01-01: la lista plana de pares se volvió difícil de leer
// con portafolios grandes. Ahora expone un "Explorar todas las
// correlaciones" colapsable con orden/filtro/búsqueda — pero SIN eliminar
// ningún par: los controles solo cambian qué se MUESTRA, el conteo total
// (`computedPairs`/`totalPairs`) siempre refleja el portafolio completo.
import { useMemo, useState } from "react";
import { Search, ChevronDown } from "lucide-react";
import { PLUS_ACCENT, PLUS_DOWN } from "@/lib/plusTheme";

export type DownsidePair = { pairLabel: string; value: number | null; insufficientData?: boolean; lowConfidence?: boolean };

function DivergingRow({ label, value, insufficient, lowConfidence, emphasized, maxAbs }: { label: string; value: number | null; insufficient?: boolean; lowConfidence?: boolean; emphasized?: boolean; maxAbs: number }) {
  const widthPct = value !== null ? (Math.abs(value) / maxAbs) * 50 : 0;
  const color = value !== null && value < 0 ? PLUS_DOWN : PLUS_ACCENT;
  return (
    <div className="flex items-center gap-3 py-1.5">
      <span className="text-[11px] font-semibold w-28 shrink-0 truncate" style={{ color: emphasized ? "var(--text)" : "var(--sub)" }}>{label}</span>
      <div className="flex-1 h-5 rounded-md overflow-hidden relative" style={{ background: "var(--border)" }}>
        <div className="absolute top-0 bottom-0 left-1/2 w-px" style={{ background: "var(--border-s)" }} />
        {!insufficient && value !== null && (
          <div
            className="h-full absolute top-0"
            style={{
              width: `${widthPct}%`,
              left: value >= 0 ? "50%" : undefined,
              right: value < 0 ? "50%" : undefined,
              background: emphasized ? color : color,
              opacity: emphasized ? 1 : lowConfidence ? 0.5 : 0.85,
            }}
          />
        )}
      </div>
      <span className="text-[11px] font-bold w-12 text-right shrink-0" style={{ color: insufficient ? "var(--muted)" : value !== null && value < 0 ? PLUS_DOWN : "var(--text)" }}>
        {insufficient ? "—" : value !== null ? (value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2)) : "—"}
      </span>
    </div>
  );
}

type Filter = "all" | "positive" | "negative" | "near_zero";
type Sort = "desc" | "asc";

export default function DownsideCorrelationBars({
  pairs, average, preliminary, computedPairs, totalPairs,
}: {
  pairs: DownsidePair[];
  average: number | null;
  preliminary?: boolean;
  computedPairs?: number;
  totalPairs?: number;
}) {
  const [exploring, setExploring] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("desc");

  const maxAbs = Math.max(0.1, ...pairs.map((p) => Math.abs(p.value ?? 0)), Math.abs(average ?? 0));
  const valid = pairs.filter((p) => !p.insufficientData && p.value !== null) as (DownsidePair & { value: number })[];

  const topPositive = valid.length ? valid.reduce((best, p) => (p.value > best.value ? p : best)) : null;
  const negatives = valid.filter((p) => p.value < 0);
  const mostNegative = negatives.length ? negatives.reduce((worst, p) => (p.value < worst.value ? p : worst)) : null;
  const nearZero = valid.length ? valid.reduce((closest, p) => (Math.abs(p.value) < Math.abs(closest.value) ? p : closest)) : null;

  const filtered = useMemo(() => {
    let list = pairs;
    if (query.trim()) {
      const q = query.trim().toUpperCase();
      list = list.filter((p) => p.pairLabel.toUpperCase().includes(q));
    }
    if (filter === "positive") list = list.filter((p) => p.value !== null && p.value > 0.1);
    if (filter === "negative") list = list.filter((p) => p.value !== null && p.value < -0.1);
    if (filter === "near_zero") list = list.filter((p) => p.value !== null && Math.abs(p.value) <= 0.1);
    return [...list].sort((a, b) => {
      const av = a.value ?? -Infinity, bv = b.value ?? -Infinity;
      return sort === "desc" ? bv - av : av - bv;
    });
  }, [pairs, query, filter, sort]);

  return (
    <div>
      <div className="pb-2 mb-2" style={{ borderBottom: "1px dashed var(--border-s)" }}>
        <DivergingRow label="Promedio" value={average} emphasized maxAbs={maxAbs} />
      </div>
      {totalPairs !== undefined && totalPairs > 0 && (
        <p className="text-[10px] leading-relaxed mb-2" style={{ color: "var(--dim)" }}>
          {average !== null
            ? `${computedPairs} de ${totalPairs} pares pudieron calcularse con suficiente historial de caídas.`
            : `Ningún par tuvo al menos 2 meses de caída del mercado en común (0 de ${totalPairs}) — se necesita más historial compartido para mostrar un promedio.`}
        </p>
      )}
      {preliminary && average !== null && (
        <p className="text-[10px] leading-relaxed mb-2" style={{ color: "var(--dim)" }}>
          Preliminar: calculado con menos meses de caída de los ideales para máxima confianza. Mejora conforme se acumule más historial.
        </p>
      )}

      {(topPositive || mostNegative || nearZero) && (
        <div className="space-y-0.5 mb-2">
          {topPositive && <DivergingRow label={`↑ ${topPositive.pairLabel}`} value={topPositive.value} maxAbs={maxAbs} />}
          {mostNegative && <DivergingRow label={`↓ ${mostNegative.pairLabel}`} value={mostNegative.value} maxAbs={maxAbs} />}
          {nearZero && nearZero.pairLabel !== topPositive?.pairLabel && nearZero.pairLabel !== mostNegative?.pairLabel && (
            <DivergingRow label={`≈0 ${nearZero.pairLabel}`} value={nearZero.value} maxAbs={maxAbs} />
          )}
        </div>
      )}

      <button
        type="button"
        onClick={() => setExploring((v) => !v)}
        className="flex items-center gap-1.5 text-[11.5px] font-bold mt-1"
        style={{ color: PLUS_ACCENT }}
      >
        Explorar todas las correlaciones ({pairs.length})
        <ChevronDown className="w-3.5 h-3.5 transition-transform" style={{ transform: exploring ? "rotate(180deg)" : "none" }} />
      </button>

      {exploring && (
        <div className="mt-3">
          <div className="flex items-center gap-2 mb-2">
            <div className="flex-1 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
              <Search className="w-3 h-3 shrink-0" style={{ color: "var(--muted)" }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar ticker…"
                className="flex-1 bg-transparent outline-none text-[11.5px]"
                style={{ color: "var(--text)" }}
              />
            </div>
            <button
              type="button"
              onClick={() => setSort((s) => (s === "desc" ? "asc" : "desc"))}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold shrink-0"
              style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--sub)" }}
            >
              {sort === "desc" ? "Mayor → menor" : "Menor → mayor"}
            </button>
          </div>
          <div className="flex gap-1.5 mb-2">
            {([["all", "Todas"], ["positive", "Positivas"], ["negative", "Negativas"], ["near_zero", "Cerca de cero"]] as [Filter, string][]).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className="px-2.5 py-1 rounded-lg text-[10.5px] font-bold"
                style={{
                  background: filter === key ? PLUS_ACCENT : "var(--raised)",
                  color: filter === key ? "#06120d" : "var(--sub)",
                  border: `1px solid ${filter === key ? PLUS_ACCENT : "var(--border)"}`,
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {filtered.length === 0 ? (
            <p className="text-[11px]" style={{ color: "var(--muted)" }}>Ningún par coincide con este filtro/búsqueda.</p>
          ) : (
            filtered.map((p) => (
              <DivergingRow key={p.pairLabel} label={p.pairLabel} value={p.value} insufficient={p.insufficientData} lowConfidence={p.lowConfidence} maxAbs={maxAbs} />
            ))
          )}
        </div>
      )}
    </div>
  );
}
