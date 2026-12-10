"use client";

import { useState } from "react";
import type { TFunction } from "i18next";
import { PieChart, ArrowLeft, Info } from "lucide-react";
import { IndicatorStrip, DistributionRow, SectionHeading, fmtMoney, fmtPct, ACCENT } from "./shared";
import { ExpandableSection } from "@/components/ui/ExpandableSection";
import { describeSectorConsequence } from "@/lib/sectorExposureSummary";
import StockAvatar from "@/components/StockAvatar";

type SectorRow = { sector: string; value: number; pct_of_verified_total: number | null };
type Position = { ticker: string; name: string | null; sector: string | null; market_value: number | null; weight_pct: number | null; verifiable: boolean };
type SectorContributor = { ticker: string; name?: string | null; contribution_pct_points: number };
type Insight = { category: string; supporting_data: Record<string, unknown> };

type Props = {
  bySector: SectorRow[];
  coveragePct: number | null;
  positions: Position[];
  insights: Insight[];
  currency: string;
  na: string;
  t: TFunction;
  lang: "es" | "en";
};

export default function SectorsView({ bySector, coveragePct, positions, insights, currency, na, t, lang }: Props) {
  const [drillSector, setDrillSector] = useState<string | null>(null);
  const sorted = [...bySector].sort((a, b) => (b.pct_of_verified_total ?? 0) - (a.pct_of_verified_total ?? 0));
  const top = sorted[0] ?? null;

  const equityPositionsFor = (sector: string) => positions.filter((p) => p.verifiable && p.sector === sector);
  const countFor = (sector: string) => equityPositionsFor(sector).length;

  if (drillSector) {
    const row = sorted.find((s) => s.sector === drillSector);
    const equityPositions = equityPositionsFor(drillSector)
      .filter((p) => p.weight_pct !== null)
      .sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0));

    // The backend only computes a full equity+ETF contributor breakdown
    // (combiner's `dominant_sector` insight, which attributes ETFs' real
    // underlying weight too) for the ONE sector it flagged as dominant —
    // never for an arbitrary sector the user might click here. Use it
    // when it matches; otherwise fall back to the real equity positions
    // tagged with this sector directly, which is always correct but
    // — for a sector with meaningful ETF-driven exposure — incomplete.
    // Fase 8: never silently present that partial list as the full
    // picture; say so explicitly instead.
    const sectorInsight = insights.find((i) => i.category === "dominant_sector" && i.supporting_data.sector === drillSector);
    const contributors = (sectorInsight?.supporting_data.contributors as SectorContributor[] | undefined) ?? null;

    const equityValueSum = equityPositions.reduce((sum, p) => sum + (p.market_value ?? 0), 0);
    const etfGapExists = row ? row.value - equityValueSum > Math.max(1, row.value * 0.02) : false;

    return (
      <div>
        <button onClick={() => setDrillSector(null)} className="flex items-center gap-1.5 mb-4 font-semibold" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
          <ArrowLeft className="w-3.5 h-3.5" />{t("portfolio.distribution.sectors.backToSectors")}
        </button>
        <SectionHeading
          icon={<PieChart className="w-4 h-4" style={{ color: ACCENT }} />}
          title={drillSector}
          subtitle={row ? t("portfolio.distribution.sectors.drillSubtitle", { pct: fmtPct(row.pct_of_verified_total, na), value: fmtMoney(row.value, currency, na) }) : undefined}
        />

        {contributors && contributors.length > 0 ? (
          <div className="divide-y" style={{ borderColor: "var(--border)" }}>
            {contributors.map((c) => (
              <div key={c.ticker} className="flex items-center gap-2.5 py-2.5">
                <StockAvatar ticker={c.ticker} size="sm" />
                <span className="flex-1 min-w-0 truncate font-semibold" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{c.name || c.ticker}</span>
                <span className="font-bold tabular-nums" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{c.contribution_pct_points.toFixed(1)}pp</span>
              </div>
            ))}
            <p className="pt-2" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.sectors.contributorsClarification")}</p>
          </div>
        ) : equityPositions.length > 0 ? (
          <>
            <div className="divide-y" style={{ borderColor: "var(--border)" }}>
              {equityPositions.map((c) => (
                <DistributionRow key={c.ticker} avatarTicker={c.ticker} label={c.name || c.ticker} sublabel={c.ticker} pct={c.weight_pct} value={c.market_value} currency={currency} na={na} />
              ))}
            </div>
            {etfGapExists && (
              <p className="mt-3 flex items-start gap-1.5" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />{t("portfolio.distribution.sectors.etfContributionNote")}
              </p>
            )}
          </>
        ) : (
          <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{t("portfolio.distribution.sectors.contributorsUnavailable")}</p>
        )}
      </div>
    );
  }

  return (
    <div>
      {top && (
        <IndicatorStrip
          items={[
            { label: t("portfolio.distribution.sectors.indicatorTop"), value: top.sector },
            { label: t("portfolio.distribution.sectors.indicatorTopPct"), value: fmtPct(top.pct_of_verified_total, na) },
            { label: t("portfolio.distribution.sectors.indicatorTopValue"), value: fmtMoney(top.value, currency, na) },
            { label: t("portfolio.distribution.sectors.indicatorTopCount"), value: String(countFor(top.sector)) },
          ]}
        />
      )}

      <SectionHeading icon={<PieChart className="w-4 h-4" style={{ color: ACCENT }} />} title={t("portfolio.distribution.sectors.title")} subtitle={t("portfolio.distribution.sectors.subtitle")} />

      {sorted.length === 0 ? (
        <p style={{ color: "var(--sub)", fontSize: "var(--fs-body)" }}>{t("portfolio.distribution.sectors.empty")}</p>
      ) : (
        <div className="divide-y" style={{ borderColor: "var(--border)" }}>
          {sorted.map((row) => (
            <DistributionRow
              key={row.sector}
              label={row.sector}
              pct={row.pct_of_verified_total}
              value={row.value}
              currency={currency}
              na={na}
              onClick={() => setDrillSector(row.sector)}
            />
          ))}
        </div>
      )}

      {top && (
        <div className="mt-5">
          <ExpandableSection title={t("portfolio.distribution.sectors.whatThisMeansToggle")}>
            <p className="leading-relaxed mb-2" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{describeSectorConsequence(top.sector, lang)}</p>
            <p style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.sectors.verifiedUniverseNote", { pct: fmtPct(coveragePct, na) })}</p>
          </ExpandableSection>
        </div>
      )}
    </div>
  );
}
