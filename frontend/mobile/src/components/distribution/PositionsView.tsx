import React, { useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { IndicatorStrip, DistributionRow, SectionHeading, ModeSwitch, fmtMoney, fmtPct } from "./shared";
import PositionsTreemap from "./PositionsTreemap";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

type Position = { ticker: string; name: string | null; market_value: number | null; verifiable: boolean; weight_pct: number | null };
type TopPosition = { ticker: string; name: string | null; weight_pct: number };
type TFunc = (key: string, options?: Record<string, unknown>) => string;

type Props = {
  positions: Position[];
  topPositions: TopPosition[]; // concentration.top_positions — already the real top 5 from the backend
  largestPct: number | null;
  totalValue: number | null;
  positionCount: number;
  currency: string;
  na: string;
  t: TFunc;
  colors: Colors;
};

export default function PositionsView({ positions, topPositions, largestPct, totalValue, positionCount, currency, na, t, colors }: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<"list" | "treemap">("list");
  const verifiable = positions
    .filter((p) => p.verifiable && p.weight_pct !== null && p.market_value !== null)
    .sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0));

  // Real aggregate from the backend's own already-capped top-5 list
  // (combiner.py's compute_concentration, top_n=5) — never recomputed.
  const top5ConcentrationPct = topPositions.reduce((sum, p) => sum + p.weight_pct, 0);
  const largest = topPositions[0] ?? null;

  return (
    <View>
      <IndicatorStrip
        colors={colors}
        items={[
          { label: t("portfolio.distribution.positions.indicatorTotal"), value: totalValue !== null ? fmtMoney(totalValue, currency, na) : na },
          { label: t("portfolio.distribution.positions.indicatorCount"), value: String(positionCount) },
          { label: t("portfolio.distribution.positions.indicatorTop5"), value: fmtPct(top5ConcentrationPct, na) },
          { label: t("portfolio.distribution.positions.indicatorLargest"), value: largest ? fmtPct(largestPct ?? largest.weight_pct, na) : na, sub: largest?.ticker },
        ]}
      />

      <SectionHeading
        colors={colors}
        icon={<Ionicons name="layers" size={16} color={colors.accentLight} />}
        title={t("portfolio.distribution.positions.title")}
        subtitle={t("portfolio.distribution.positions.subtitle")}
      />

      <ModeSwitch
        colors={colors}
        value={mode}
        onChange={setMode}
        options={[
          { key: "list", label: t("portfolio.distribution.positions.modeList") },
          { key: "treemap", label: t("portfolio.distribution.positions.modeTreemap") },
        ]}
      />

      {verifiable.length === 0 ? (
        <Text style={{ color: colors.textSub, fontSize: 13 }}>{t("portfolio.distribution.sectors.empty")}</Text>
      ) : mode === "list" ? (
        <View>
          {verifiable.map((p) => (
            <DistributionRow
              key={p.ticker}
              colors={colors}
              avatarTicker={p.ticker}
              label={p.name || p.ticker}
              sublabel={p.ticker}
              pct={p.weight_pct}
              value={p.market_value}
              currency={currency}
              na={na}
              onPress={() => router.push(`/stock/${p.ticker}` as any)}
            />
          ))}
        </View>
      ) : (
        <PositionsTreemap
          colors={colors}
          positions={verifiable.map((p) => ({ ticker: p.ticker, name: p.name, weight_pct: p.weight_pct ?? 0, market_value: p.market_value ?? 0 }))}
          currency={currency}
          na={na}
        />
      )}

      {/* Concentración — Fase 3C: info descriptiva, nunca etiquetada
          automáticamente como riesgo. */}
      {topPositions.length > 0 && (
        <View style={{ marginTop: 20 }}>
          <Text style={[styles.sectionLabel, { color: colors.textSub }]}>{t("portfolio.distribution.positions.concentrationTitle")}</Text>
          <View style={styles.concentrationBar}>
            {topPositions.map((p) => (
              <View key={p.ticker} style={{ height: 8, borderRadius: 4, width: `${Math.max(4, p.weight_pct)}%`, backgroundColor: colors.accentLight, opacity: Math.min(1, 0.4 + p.weight_pct / 50) }} />
            ))}
            <View style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.bgRaised }} />
          </View>
          <Text style={{ color: colors.text, fontSize: 12.5, marginTop: 10, marginBottom: 10, lineHeight: 18 }}>
            {t("portfolio.distribution.positions.concentrationNote", { pct: top5ConcentrationPct.toFixed(1) })}
          </Text>
          <View style={styles.chipRow}>
            {topPositions.map((p) => (
              <View key={p.ticker} style={[styles.chip, { backgroundColor: colors.bgRaised }]}>
                <StockAvatar ticker={p.ticker} size={20} />
                <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700", marginLeft: 5 }}>{p.ticker}</Text>
                <Text style={{ color: colors.textSub, fontSize: 12, marginLeft: 5 }}>{fmtPct(p.weight_pct, na)}</Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionLabel: { fontSize: 11, fontWeight: "800", textTransform: "uppercase", marginBottom: 8 },
  concentrationBar: { flexDirection: "row", alignItems: "center", gap: 6 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
});
