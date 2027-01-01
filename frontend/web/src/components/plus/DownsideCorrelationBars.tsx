"use client";

// Nuvos Plus — correlación en caídas por par de activos + promedio.
// Definición estadística exacta: docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md § "Correlación en caídas".
import { PLUS_ACCENT } from "@/lib/plusTheme";

export type DownsidePair = { pairLabel: string; value: number | null; insufficientData?: boolean; lowConfidence?: boolean };

export default function DownsideCorrelationBars({ pairs, average, preliminary, computedPairs, totalPairs }: { pairs: DownsidePair[]; average: number | null; preliminary?: boolean; computedPairs?: number; totalPairs?: number }) {
  const maxAbs = Math.max(0.1, ...pairs.map((p) => Math.abs(p.value ?? 0)), Math.abs(average ?? 0));

  function Row({ label, value, insufficient, lowConfidence, emphasized }: { label: string; value: number | null; insufficient?: boolean; lowConfidence?: boolean; emphasized?: boolean }) {
    const widthPct = value !== null ? (Math.abs(value) / maxAbs) * 100 : 0;
    return (
      <div className="flex items-center gap-3 py-1.5">
        <span className="text-[11px] font-semibold w-28 shrink-0 truncate" style={{ color: emphasized ? "var(--text)" : "var(--sub)" }}>{label}</span>
        <div className="flex-1 h-5 rounded-md overflow-hidden" style={{ background: "var(--border)" }}>
          {!insufficient && value !== null && (
            <div
              className="h-full rounded-md"
              style={{ width: `${widthPct}%`, background: emphasized ? PLUS_ACCENT : "var(--accent-d)", opacity: lowConfidence ? 0.55 : 1 }}
            />
          )}
        </div>
        <span className="text-[11px] font-bold w-12 text-right shrink-0" style={{ color: insufficient ? "var(--muted)" : "var(--text)" }}>
          {insufficient ? "—" : value !== null ? value.toFixed(2) : "—"}
        </span>
      </div>
    );
  }

  return (
    <div>
      {pairs.map((p) => (
        <Row key={p.pairLabel} label={p.pairLabel} value={p.value} insufficient={p.insufficientData} lowConfidence={p.lowConfidence} />
      ))}
      <div className="mt-1 pt-2" style={{ borderTop: "1px dashed var(--border-s)" }}>
        <Row label="Promedio" value={average} emphasized />
      </div>
      {totalPairs !== undefined && totalPairs > 0 && (
        <p className="text-[10px] leading-relaxed mt-1.5" style={{ color: "var(--dim)" }}>
          {average !== null
            ? `${computedPairs} de ${totalPairs} pares pudieron calcularse con suficiente historial de caídas.`
            : `Ningún par tuvo al menos 2 meses de caída del mercado en común (0 de ${totalPairs}) — se necesita más historial compartido para mostrar un promedio.`}
        </p>
      )}
      {preliminary && average !== null && (
        <p className="text-[10px] leading-relaxed mt-1.5" style={{ color: "var(--dim)" }}>
          Preliminar: calculado con menos meses de caída de los ideales para máxima confianza. Mejora conforme se acumule más historial.
        </p>
      )}
    </div>
  );
}
