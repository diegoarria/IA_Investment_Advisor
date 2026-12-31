import React, { useMemo, useState } from "react";
import { View, Text, StyleSheet, TouchableOpacity } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { IndicatorStrip, DistributionRow, SectionHeading, ModeSwitch, fmtMoney, fmtPct } from "./shared";
import PositionsTreemap from "./PositionsTreemap";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

type Position = { ticker: string; name: string | null; market_value: number | null; verifiable: boolean; weight_pct: number | null; shares?: number };
type TopPosition = { ticker: string; name: string | null; weight_pct: number };
type TFunc = (key: string, options?: Record<string, unknown>) => string;
type SortKey = "weight_desc" | "weight_asc" | "value_desc" | "name_asc";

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

const SORT_OPTIONS: { key: SortKey; i18nKey: string }[] = [
  { key: "weight_desc", i18nKey: "sortWeightDesc" },
  { key: "weight_asc", i18nKey: "sortWeightAsc" },
  { key: "value_desc", i18nKey: "sortValueDesc" },
  { key: "name_asc", i18nKey: "sortNameAsc" },
];

export default function PositionsView({ positions, topPositions, largestPct, totalValue, positionCount, currency, na, t, colors }: Props) {
  const router = useRouter();
  const [mode, setMode] = useState<"list" | "treemap">("list");
  const [sort, setSort] = useState<SortKey>("weight_desc");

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
      default: return arr;
    }
  }, [verifiable, sort]);

  // Real aggregate from the backend's own already-capped top-5 list
  // (combiner.py's compute_concentration, top_n=5) — never recomputed.
  const top5ConcentrationPct = topPositions.reduce((sum, p) => sum + p.weight_pct, 0);
  const largest = topPositions[0] ?? null;

  // Top-10 — computed here from the same verified universe already
  // received (no backend change, no second fetch); never padded past
  // the real count of verifiable positions.
  const n10 = Math.min(10, verifiable.length);
  const top10 = verifiable.slice(0, n10);
  const top10ConcentrationPct = top10.reduce((sum, p) => sum + (p.weight_pct ?? 0), 0);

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
          <View style={styles.sortRow}>
            {SORT_OPTIONS.map((o) => (
              <TouchableOpacity
                key={o.key}
                onPress={() => setSort(o.key)}
                style={[styles.sortChip, { backgroundColor: sort === o.key ? colors.accentLight : colors.bgRaised }]}
                activeOpacity={0.8}
              >
                <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: sort === o.key ? "#04140c" : colors.textSub }}>
                  {t(`portfolio.distribution.positions.${o.i18nKey}`)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {sorted.map((p) => (
            <DistributionRow
              key={p.ticker}
              colors={colors}
              avatarTicker={p.ticker}
              label={p.name || p.ticker}
              sublabel={typeof p.shares === "number" ? `${p.ticker} · ${p.shares.toLocaleString()} acciones` : p.ticker}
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
          positions={verifiable.map((p) => ({ ticker: p.ticker, name: p.name, weight_pct: p.weight_pct ?? 0, market_value: p.market_value ?? 0, shares: p.shares }))}
          currency={currency}
          na={na}
        />
      )}

      {/* Concentración — rediseño 2026-12-18: top 5 (backend) y top 10
          (calculado del mismo universo verificado ya recibido). Nunca
          etiquetada como "riesgo" o "peligro" automáticamente. */}
      {topPositions.length > 0 && (
        <View style={{ marginTop: 20 }}>
          <Text style={[styles.sectionLabel, { color: colors.textSub }]}>{t("portfolio.distribution.positions.concentrationTitle")}</Text>

          <View style={[styles.statsRow, { borderColor: colors.border }]}>
            <View style={[styles.statCell, { borderColor: colors.border }]}>
              <Text style={[styles.statValue, { color: colors.text }]}>{fmtPct(top5ConcentrationPct, na)}</Text>
              <Text style={[styles.statLabel, { color: colors.textMuted }]}>{t("portfolio.distribution.positions.concentrationTop5Label")}</Text>
            </View>
            <View style={styles.statCell}>
              <Text style={[styles.statValue, { color: colors.text }]}>{fmtPct(top10ConcentrationPct, na)}</Text>
              <Text style={[styles.statLabel, { color: colors.textMuted }]}>
                {n10 < 10
                  ? t("portfolio.distribution.positions.concentrationAllLabel", { count: n10 })
                  : t("portfolio.distribution.positions.concentrationTop10Label")}
              </Text>
            </View>
          </View>

          <View style={styles.segmentedBar}>
            {top10.map((p, i) => (
              <View key={p.ticker} style={{ height: 10, borderRadius: 5, width: `${Math.max(1, p.weight_pct ?? 0)}%`, backgroundColor: colors.accentLight, opacity: i < 5 ? 1 : 0.55 }} />
            ))}
            <View style={{ flex: 1, height: 10, borderRadius: 5, backgroundColor: colors.bgRaised }} />
          </View>

          <Text style={{ color: colors.text, fontSize: 12.5, marginTop: 10, marginBottom: 14, lineHeight: 18 }}>
            {n10 < 10
              ? t("portfolio.distribution.positions.concentrationNoteAll", { pct: top10ConcentrationPct.toFixed(1), count: n10 })
              : t("portfolio.distribution.positions.concentrationNote10", { pct5: top5ConcentrationPct.toFixed(1), pct10: top10ConcentrationPct.toFixed(1), restPct: Math.max(0, 100 - top10ConcentrationPct).toFixed(1) })}
          </Text>

          {top10.map((p, i) => (
            <View key={p.ticker} style={styles.barRow}>
              <StockAvatar ticker={p.ticker} size={24} />
              <Text style={[styles.barTicker, { color: colors.text }]} numberOfLines={1}>{p.ticker}</Text>
              <View style={[styles.barTrack, { backgroundColor: colors.bgRaised }]}>
                <View style={{ height: 6, borderRadius: 3, width: `${Math.max(2, ((p.weight_pct ?? 0) / Math.max(0.01, top10[0]?.weight_pct ?? 1)) * 100)}%`, backgroundColor: colors.accentLight, opacity: i < 5 ? 1 : 0.55 }} />
              </View>
              <Text style={[styles.barPct, { color: colors.textSub }]}>{fmtPct(p.weight_pct, na)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sortRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 },
  sortChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  sectionLabel: { fontSize: 11, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", marginBottom: 10 },
  statsRow: { flexDirection: "row", borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", marginBottom: 12 },
  statCell: { flex: 1, paddingHorizontal: 12, paddingVertical: 10, borderRightWidth: StyleSheet.hairlineWidth },
  statValue: { fontSize: 18, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3 },
  statLabel: { fontSize: 10.5, fontFamily: "DMSans_700Bold", marginTop: 2 },
  segmentedBar: { flexDirection: "row", alignItems: "center", gap: 2 },
  barRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  barTicker: { fontSize: 12, fontFamily: "DMSans_700Bold", width: 46 },
  barTrack: { flex: 1, height: 6, borderRadius: 3, overflow: "hidden" },
  barPct: { fontSize: 11.5, fontFamily: "DMSans_700Bold", width: 42, textAlign: "right" },
});
