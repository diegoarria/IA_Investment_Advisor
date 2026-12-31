import React, { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { IndicatorStrip, DistributionRow, SectionHeading, Expandable, fmtMoney, fmtPct } from "./shared";
import { describeSectorConsequence } from "../../lib/sectorExposureSummary";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

type SectorRow = { sector: string; value: number; pct_of_verified_total: number | null };
type Position = { ticker: string; name: string | null; sector: string | null; market_value: number | null; weight_pct: number | null; verifiable: boolean };
type SectorContributor = { ticker: string; name?: string | null; contribution_pct_points: number };
type Insight = { category: string; supporting_data: Record<string, unknown> };
type TFunc = (key: string, options?: Record<string, unknown>) => string;

type Props = {
  bySector: SectorRow[];
  coveragePct: number | null;
  positions: Position[];
  insights: Insight[];
  currency: string;
  na: string;
  t: TFunc;
  lang: "es" | "en";
  colors: Colors;
};

// Mirrors Web's drill-in exactly (frontend/web/.../SectorsView.tsx): the
// backend only computes a full equity+ETF contributor breakdown for the
// ONE sector its own dominant_sector insight flagged — never for an
// arbitrary sector tapped here. Use it when it matches; otherwise fall
// back to directly-tagged equities, and say so explicitly when there's
// a real ETF-driven gap, never presenting that partial list as complete.
export default function SectorsView({ bySector, coveragePct, positions, insights, currency, na, t, lang, colors }: Props) {
  const [drillSector, setDrillSector] = useState<string | null>(null);
  const sorted = [...bySector].sort((a, b) => (b.pct_of_verified_total ?? 0) - (a.pct_of_verified_total ?? 0));
  const top = sorted[0] ?? null;

  const equityPositionsFor = (sector: string) => positions.filter((p) => p.verifiable && p.sector === sector);
  const countFor = (sector: string) => equityPositionsFor(sector).length;

  if (drillSector) {
    const row = sorted.find((s) => s.sector === drillSector);
    const equityPositions = equityPositionsFor(drillSector).filter((p) => p.weight_pct !== null).sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0));
    const sectorInsight = insights.find((i) => i.category === "dominant_sector" && i.supporting_data.sector === drillSector);
    const contributors = (sectorInsight?.supporting_data.contributors as SectorContributor[] | undefined) ?? null;
    const equityValueSum = equityPositions.reduce((sum, p) => sum + (p.market_value ?? 0), 0);
    const etfGapExists = row ? row.value - equityValueSum > Math.max(1, row.value * 0.02) : false;

    return (
      <View>
        <TouchableOpacity onPress={() => setDrillSector(null)} style={styles.backBtn} activeOpacity={0.7}>
          <Ionicons name="chevron-back" size={16} color={colors.textSub} />
          <Text style={{ color: colors.textSub, fontSize: 13, fontFamily: "DMSans_600SemiBold" }}>{t("portfolio.distribution.sectors.backToSectors")}</Text>
        </TouchableOpacity>
        <SectionHeading
          colors={colors}
          icon={<Ionicons name="pie-chart" size={16} color={colors.accentLight} />}
          title={drillSector}
          subtitle={row ? t("portfolio.distribution.sectors.drillSubtitle", { pct: fmtPct(row.pct_of_verified_total, na), value: fmtMoney(row.value, currency, na) }) : undefined}
        />

        {contributors && contributors.length > 0 ? (
          <View>
            {contributors.map((c) => (
              <View key={c.ticker} style={styles.contributorRow}>
                <StockAvatar ticker={c.ticker} size={26} />
                <Text style={{ flex: 1, marginLeft: 8, color: colors.text, fontSize: 13, fontFamily: "DMSans_600SemiBold" }} numberOfLines={1}>{c.name || c.ticker}</Text>
                <Text style={{ color: colors.text, fontSize: 13, fontFamily: "DMSans_800ExtraBold" }}>{c.contribution_pct_points.toFixed(1)}pp</Text>
              </View>
            ))}
            <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 6 }}>{t("portfolio.distribution.sectors.contributorsClarification")}</Text>
          </View>
        ) : equityPositions.length > 0 ? (
          <View>
            {equityPositions.map((c) => (
              <DistributionRow key={c.ticker} colors={colors} avatarTicker={c.ticker} label={c.name || c.ticker} sublabel={c.ticker} pct={c.weight_pct} value={c.market_value} currency={currency} na={na} />
            ))}
            {etfGapExists && (
              <View style={styles.noteRow}>
                <Ionicons name="information-circle-outline" size={14} color={colors.textSub} style={{ marginTop: 1 }} />
                <Text style={{ flex: 1, color: colors.textSub, fontSize: 12.5, marginLeft: 6, lineHeight: 17 }}>{t("portfolio.distribution.sectors.etfContributionNote")}</Text>
              </View>
            )}
          </View>
        ) : (
          <Text style={{ color: colors.textSub, fontSize: 12.5 }}>{t("portfolio.distribution.sectors.contributorsUnavailable")}</Text>
        )}
      </View>
    );
  }

  return (
    <View>
      {top && (
        <IndicatorStrip
          colors={colors}
          items={[
            { label: t("portfolio.distribution.sectors.indicatorTop"), value: top.sector },
            { label: t("portfolio.distribution.sectors.indicatorTopPct"), value: fmtPct(top.pct_of_verified_total, na) },
            { label: t("portfolio.distribution.sectors.indicatorTopValue"), value: fmtMoney(top.value, currency, na) },
            { label: t("portfolio.distribution.sectors.indicatorTopCount"), value: String(countFor(top.sector)) },
          ]}
        />
      )}

      <SectionHeading colors={colors} icon={<Ionicons name="pie-chart" size={16} color={colors.accentLight} />} title={t("portfolio.distribution.sectors.title")} subtitle={undefined} />

      {sorted.length === 0 ? (
        <Text style={{ color: colors.textSub, fontSize: 13 }}>{t("portfolio.distribution.sectors.empty")}</Text>
      ) : (
        <View>
          {sorted.map((row) => (
            <DistributionRow
              key={row.sector}
              colors={colors}
              label={row.sector}
              pct={row.pct_of_verified_total}
              value={row.value}
              currency={currency}
              na={na}
              onPress={() => setDrillSector(row.sector)}
            />
          ))}
        </View>
      )}

      {top && (
        <View style={{ marginTop: 18 }}>
          <Expandable colors={colors} title={t("portfolio.distribution.sectors.whatThisMeansToggle")}>
            <Text style={{ color: colors.textSub, fontSize: 12.5, lineHeight: 18, marginBottom: 8 }}>{describeSectorConsequence(top.sector, lang)}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 11 }}>{t("portfolio.distribution.sectors.verifiedUniverseNote", { pct: fmtPct(coveragePct, na) })}</Text>
          </Expandable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  backBtn: { flexDirection: "row", alignItems: "center", gap: 2, marginBottom: 14 },
  contributorRow: { flexDirection: "row", alignItems: "center", paddingVertical: 8 },
  noteRow: { flexDirection: "row", alignItems: "flex-start", marginTop: 10 },
});
