"use client";

import { useState } from "react";
import type { TFunction } from "i18next";
import { useRouter } from "next/navigation";
import { Layers } from "lucide-react";
import { IndicatorStrip, DistributionRow, SectionHeading, ModeSwitch, fmtMoney, fmtPct, ACCENT } from "./shared";
import PositionsTreemap from "./PositionsTreemap";
import StockAvatar from "@/components/StockAvatar";

type Position = {
  ticker: string; name: string | null; market_value: number | null; verifiable: boolean; weight_pct: number | null;
};
type TopPosition = { ticker: string; name: string | null; weight_pct: number };

type Props = {
  positions: Position[];
  topPositions: TopPosition[]; // concentration.top_positions — already the real top 5 from the backend
  largestPct: number | null;
  totalValue: number | null;
  positionCount: number;
  currency: string;
  na: string;
  t: TFunction;
};

export default function PositionsView({ positions, topPositions, largestPct, totalValue, positionCount, currency, na, t }: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<"list" | "treemap">("list");
  const verifiable = positions
    .filter((p) => p.verifiable && p.weight_pct !== null && p.market_value !== null)
    .sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0));

  // Real aggregate from the backend's own already-capped top-5 list
  // (combiner.py's compute_concentration, top_n=5) — never recomputed
  // from a different slice, never guessed.
  const top5ConcentrationPct = topPositions.reduce((sum, p) => sum + p.weight_pct, 0);
  const largest = topPositions[0] ?? null;

  return (
    <div>
      <IndicatorStrip
        items={[
          { label: t("portfolio.distribution.positions.indicatorTotal"), value: totalValue !== null ? fmtMoney(totalValue, currency, na) : na },
          { label: t("portfolio.distribution.positions.indicatorCount"), value: String(positionCount) },
          { label: t("portfolio.distribution.positions.indicatorTop5"), value: fmtPct(top5ConcentrationPct, na) },
          { label: t("portfolio.distribution.positions.indicatorLargest"), value: largest ? fmtPct(largestPct ?? largest.weight_pct, na) : na, sub: largest?.ticker },
        ]}
      />

      <SectionHeading icon={<Layers className="w-4 h-4" style={{ color: ACCENT }} />} title={t("portfolio.distribution.positions.title")} subtitle={t("portfolio.distribution.positions.subtitle")} />

      <ModeSwitch
        value={mode}
        onChange={setMode}
        options={[
          { key: "list", label: t("portfolio.distribution.positions.modeList") },
          { key: "treemap", label: t("portfolio.distribution.positions.modeTreemap") },
        ]}
      />

      {verifiable.length === 0 ? (
        <p style={{ color: "var(--sub)", fontSize: "var(--fs-body)" }}>{t("portfolio.distribution.sectors.empty")}</p>
      ) : mode === "list" ? (
        <div className="divide-y" style={{ borderColor: "var(--border)" }}>
          {verifiable.map((p) => (
            <DistributionRow
              key={p.ticker}
              avatarTicker={p.ticker}
              label={p.name || p.ticker}
              sublabel={p.ticker}
              pct={p.weight_pct}
              value={p.market_value}
              currency={currency}
              na={na}
              onClick={() => router.push(`/stock/${p.ticker}`)}
            />
          ))}
        </div>
      ) : (
        <PositionsTreemap
          positions={verifiable.map((p) => ({ ticker: p.ticker, name: p.name, weight_pct: p.weight_pct ?? 0, market_value: p.market_value ?? 0 }))}
          currency={currency}
          na={na}
        />
      )}

      {/* Concentración — Fase 3C: las 5 principales y su peso acumulado,
          presentada como información descriptiva, nunca etiquetada como
          "riesgo" o "peligro" automáticamente. */}
      {topPositions.length > 0 && (
        <div className="mt-6">
          <p className="font-black uppercase tracking-wide mb-2" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
            {t("portfolio.distribution.positions.concentrationTitle")}
          </p>
          <div className="flex items-center gap-1.5 mb-3">
            {topPositions.map((p) => (
              <div key={p.ticker} className="h-2 rounded-full" style={{ width: `${Math.max(4, p.weight_pct)}%`, background: ACCENT, opacity: Math.min(1, 0.4 + p.weight_pct / 50) }} />
            ))}
            <div className="flex-1 h-2 rounded-full" style={{ background: "var(--raised)" }} />
          </div>
          <p className="mb-3" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>
            {t("portfolio.distribution.positions.concentrationNote", { pct: top5ConcentrationPct.toFixed(1) })}
          </p>
          <div className="flex flex-wrap gap-2">
            {topPositions.map((p) => (
              <div key={p.ticker} className="flex items-center gap-1.5 rounded-full px-2.5 py-1" style={{ background: "var(--raised)" }}>
                <StockAvatar ticker={p.ticker} size="sm" />
                <span className="font-semibold" style={{ color: "var(--text)", fontSize: "var(--fs-label)" }}>{p.ticker}</span>
                <span style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{fmtPct(p.weight_pct, na)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
