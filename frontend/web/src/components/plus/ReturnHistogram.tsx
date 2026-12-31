"use client";

// Nuvos Plus — histograma de distribución de retornos mensuales, un activo
// por gráfico (se usa en small-multiples). Binning fijo sobre los datos que
// recibe — nunca simula ni rellena huecos para que "se vea bien" (dataviz:
// "plot the data you have").
export default function ReturnHistogram({
  label, color, monthlyReturnsPct, w = 220, h = 110,
}: {
  label: string;
  color: string;
  monthlyReturnsPct: number[];
  w?: number;
  h?: number;
}) {
  if (monthlyReturnsPct.length < 2) {
    return (
      <div className="flex items-center justify-center text-[11px]" style={{ width: w, height: h, color: "var(--muted)" }}>
        Historia insuficiente
      </div>
    );
  }
  const min = Math.min(...monthlyReturnsPct);
  const max = Math.max(...monthlyReturnsPct);
  const binCount = 9;
  const binWidth = (max - min || 1) / binCount;
  const bins = new Array(binCount).fill(0);
  monthlyReturnsPct.forEach((r) => {
    const idx = Math.min(binCount - 1, Math.floor((r - min) / binWidth));
    bins[Math.max(0, idx)] += 1;
  });
  const maxCount = Math.max(...bins);
  const padBottom = 16;
  const plotH = h - padBottom;
  const barW = w / binCount;

  return (
    <div>
      <p className="text-[11px] font-bold mb-1" style={{ color: "var(--text)" }}>{label}</p>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto">
        <line x1={0} x2={w} y1={plotH} y2={plotH} stroke="var(--border)" strokeWidth={1} />
        {bins.map((count, i) => {
          const barH = maxCount > 0 ? (count / maxCount) * (plotH - 6) : 0;
          const x = i * barW;
          const zeroInBin = min + i * binWidth <= 0 && 0 < min + (i + 1) * binWidth;
          return (
            <rect
              key={i}
              x={x + 1.5} y={plotH - barH}
              width={Math.max(barW - 3, 1)} height={barH}
              rx={2}
              fill={zeroInBin ? color : `${color}99`}
            />
          );
        })}
      </svg>
      <div className="flex justify-between text-[9px] mt-0.5" style={{ color: "var(--dim)" }}>
        <span>{min.toFixed(1)}%</span>
        <span>Retorno mensual</span>
        <span>{max.toFixed(1)}%</span>
      </div>
    </div>
  );
}
