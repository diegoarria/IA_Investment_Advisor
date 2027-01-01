"use client";

// Nuvos Plus — resumen educativo de la matriz completa (2026-12-31, Diego:
// sección 4 — "no utilizar únicamente el promedio para calificar la
// diversificación"). Todos los números vienen de
// correlation.py::summarize_correlation_matrix; este componente solo
// traduce esos números a una frase legible.
export type CorrelationSummaryData = {
  average: number;
  analyzed_pairs: number;
  total_pairs: number;
  coverage_pct: number;
  highest_pair: { a: string; b: string; value: number };
  lowest_pair: { a: string; b: string; value: number };
  negative_pairs: { a: string; b: string; value: number }[];
};

export default function CorrelationSummary({ summary, topWeightPct }: { summary: CorrelationSummaryData; topWeightPct: number | null }) {
  return (
    <div className="mt-3 ml-10 space-y-1.5">
      <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
        Se analizaron <strong>{summary.analyzed_pairs} de {summary.total_pairs}</strong> pares posibles ({summary.coverage_pct.toFixed(0)}% de cobertura), con un promedio de <strong>{summary.average.toFixed(2)}</strong>.
      </p>
      <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
        El par más correlacionado es <strong>{summary.highest_pair.a} ↔ {summary.highest_pair.b}</strong> ({summary.highest_pair.value.toFixed(2)}); el menos relacionado es <strong>{summary.lowest_pair.a} ↔ {summary.lowest_pair.b}</strong> ({summary.lowest_pair.value.toFixed(2)}).
      </p>
      {summary.negative_pairs.length > 0 ? (
        <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
          {summary.negative_pairs.length === 1 ? "Hay un par" : `Hay ${summary.negative_pairs.length} pares`} con correlación negativa: {summary.negative_pairs.map((p) => `${p.a} ↔ ${p.b} (${p.value.toFixed(2)})`).join(", ")}.
        </p>
      ) : (
        <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
          Ningún par muestra correlación negativa en el periodo analizado.
        </p>
      )}
      <p className="text-[11px] leading-relaxed" style={{ color: "var(--dim)" }}>
        Este promedio es solo una señal entre varias — la concentración real de tu portafolio también importa
        {topWeightPct != null && topWeightPct >= 40 ? ` (tu posición más grande representa ${topWeightPct.toFixed(0)}% del total).` : "."}
      </p>
    </div>
  );
}
