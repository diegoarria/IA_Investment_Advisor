"use client";

import { useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useRouter } from "next/navigation";
import { Layers } from "lucide-react";
import { IndicatorStrip, DistributionRow, SectionHeading, ModeSwitch, fmtMoney, fmtPct, ACCENT } from "./shared";
import PositionsTreemap from "./PositionsTreemap";
import StockAvatar from "@/components/StockAvatar";

type Position = {
  ticker: string; name: string | null; market_value: number | null; verifiable: boolean; weight_pct: number | null;
  shares?: number;
};
type TopPosition = { ticker: string; name: string | null; weight_pct: number };
type SortKey = "weight_desc" | "weight_asc" | "value_desc" | "name_asc";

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
  const [sort, setSort] = useState<SortKey>("weight_desc");

  // Base verified universe, ranked by weight — this ranking (not the
  // user's chosen sort below) is what feeds the Treemap and the
  // concentration module, since both need the REAL top-N regardless of
  // how the list happens to be sorted on screen.
  const verifiable = useMemo(
    () => positions
      .filter((p) => p.verifiable && p.weight_pct !== null && p.market_value !== null)
      .sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0)),
    [positions]
  );

  const sorted = useMemo(() => {
    const arr = [...verifiable];
    switch (sort) {
      case "weight_asc": return arr.sort((a, b) => (a.weight_pct ?? 0) - (b.weight_pct ?? 0));
      case "value_desc": return arr.sort((a, b) => (b.market_value ?? 0) - (a.market_value ?? 0));
      case "name_asc": return arr.sort((a, b) => (a.name || a.ticker).localeCompare(b.name || b.ticker));
      default: return arr; // already weight_desc
    }
  }, [verifiable, sort]);

  // Real aggregate from the backend's own already-capped top-5 list
  // (combiner.py's compute_concentration, top_n=5) — never recomputed
  // from a different slice, never guessed.
  const top5ConcentrationPct = topPositions.reduce((sum, p) => sum + p.weight_pct, 0);
  const largest = topPositions[0] ?? null;

  // Top-10 concentration — computed here, client-side, from the SAME
  // verified universe the backend already sent (not a separate fetch,
  // not a backend change, brief §10 "no migraciones"). When the
  // portfolio has fewer than 10 verifiable positions, n10 is that
  // smaller real count — never padded or extrapolated to claim a "top
  // 10" that doesn't exist (brief §7 "no inventar valores").
  const n10 = Math.min(10, verifiable.length);
  const top10 = verifiable.slice(0, n10);
  const top10ConcentrationPct = top10.reduce((sum, p) => sum + (p.weight_pct ?? 0), 0);
  const restPct = Math.max(0, 100 - top10ConcentrationPct);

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
        <div>
          <div className="flex items-center justify-end gap-2 mb-2">
            <label style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.positions.sortLabel")}</label>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              className="rounded-lg px-2 py-1 font-semibold"
              style={{ background: "var(--raised)", color: "var(--text)", fontSize: "var(--fs-label)", border: "1px solid var(--border)" }}
            >
              <option value="weight_desc">{t("portfolio.distribution.positions.sortWeightDesc")}</option>
              <option value="weight_asc">{t("portfolio.distribution.positions.sortWeightAsc")}</option>
              <option value="value_desc">{t("portfolio.distribution.positions.sortValueDesc")}</option>
              <option value="name_asc">{t("portfolio.distribution.positions.sortNameAsc")}</option>
            </select>
          </div>
          <div className="divide-y" style={{ borderColor: "var(--border)" }}>
            {sorted.map((p) => (
              <DistributionRow
                key={p.ticker}
                avatarTicker={p.ticker}
                label={p.name || p.ticker}
                sublabel={typeof p.shares === "number" ? `${p.ticker} · ${p.shares.toLocaleString()} acciones` : p.ticker}
                pct={p.weight_pct}
                value={p.market_value}
                currency={currency}
                na={na}
                onClick={() => router.push(`/stock/${p.ticker}`)}
              />
            ))}
          </div>
        </div>
      ) : (
        <PositionsTreemap
          positions={verifiable.map((p) => ({ ticker: p.ticker, name: p.name, weight_pct: p.weight_pct ?? 0, market_value: p.market_value ?? 0, shares: p.shares }))}
          currency={currency}
          na={na}
        />
      )}

      {/* Concentración — rediseño 2026-12-18: top 5 (backend, autoritativo)
          Y top 10 (calculado aquí del mismo universo verificado ya
          recibido, nunca una llamada aparte ni datos inventados),
          presentada como información descriptiva, nunca etiquetada como
          "riesgo" o "peligro" automáticamente (brief §4/§7). */}
      {topPositions.length > 0 && (
        <div className="mt-6">
          <p className="font-black uppercase tracking-wide mb-3" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
            {t("portfolio.distribution.positions.concentrationTitle")}
          </p>

          <div className="grid grid-cols-2 gap-px rounded-xl overflow-hidden mb-4" style={{ background: "var(--border)" }}>
            <div className="px-3 py-2.5" style={{ background: "var(--bg)" }}>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-h2)" }}>{fmtPct(top5ConcentrationPct, na)}</p>
              <p style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.positions.concentrationTop5Label")}</p>
            </div>
            <div className="px-3 py-2.5" style={{ background: "var(--bg)" }}>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-h2)" }}>{fmtPct(top10ConcentrationPct, na)}</p>
              <p style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>
                {n10 < 10
                  ? t("portfolio.distribution.positions.concentrationAllLabel", { count: n10 })
                  : t("portfolio.distribution.positions.concentrationTop10Label")}
              </p>
            </div>
          </div>

          {/* Barra segmentada: cada posición del top-10 como un segmento
              proporcional, más el resto del portafolio como remanente —
              nunca inventa un 100% cuando hay posiciones no verificables
              fuera de este universo. */}
          <div className="flex items-center gap-[2px] h-2.5 rounded-full overflow-hidden mb-3">
            {top10.map((p, i) => (
              <div
                key={p.ticker}
                title={`${p.ticker} · ${fmtPct(p.weight_pct, na)}`}
                className="h-full"
                style={{ width: `${Math.max(1, p.weight_pct ?? 0)}%`, background: ACCENT, opacity: i < 5 ? 1 : 0.55 }}
              />
            ))}
            <div className="flex-1 h-full" style={{ background: "var(--raised)" }} />
          </div>
          <p className="mb-4" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>
            {n10 < 10
              ? t("portfolio.distribution.positions.concentrationNoteAll", { pct: top10ConcentrationPct.toFixed(1), count: n10 })
              : t("portfolio.distribution.positions.concentrationNote10", { pct5: top5ConcentrationPct.toFixed(1), pct10: top10ConcentrationPct.toFixed(1), restPct: restPct.toFixed(1) })}
          </p>

          <div className="space-y-2">
            {top10.map((p, i) => (
              <div key={p.ticker} className="flex items-center gap-2.5">
                <StockAvatar ticker={p.ticker} size="sm" />
                <span className="font-semibold w-14 shrink-0" style={{ color: "var(--text)", fontSize: "var(--fs-label)" }}>{p.ticker}</span>
                <div className="flex-1 h-[6px] rounded-full overflow-hidden" style={{ background: "var(--raised)" }}>
                  <div className="h-full rounded-full" style={{ width: `${Math.max(2, ((p.weight_pct ?? 0) / Math.max(0.01, top10[0]?.weight_pct ?? 1)) * 100)}%`, background: ACCENT, opacity: i < 5 ? 1 : 0.55 }} />
                </div>
                <span className="w-12 text-right tabular-nums font-semibold shrink-0" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{fmtPct(p.weight_pct, na)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
