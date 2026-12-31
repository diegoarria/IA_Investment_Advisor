import React, { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { DistributionRow, SectionHeading, ModeSwitch, Expandable, fmtPct } from "./shared";
import WorldMap from "./WorldMap";
import type { Colors } from "../../lib/ThemeContext";

type CountryRow = { country: string; value: number; pct_of_asset_class_value: number | null; methodology: "equity_domicile" | "etf_underlying" };
type TFunc = (key: string, options?: Record<string, unknown>) => string;

type Props = {
  byCountry: CountryRow[];
  etfCoveragePct: number | null;
  equityCoveragePct: number | null;
  nonApplicableValue: number;
  currency: string;
  na: string;
  t: TFunc;
  colors: Colors;
};

// Mirrors Web's GeographyView exactly, including its own QA-pass fix
// (2026-12-09): map mode shows exactly ONE WorldMap at a time via a
// dataset sub-switch — never two maps mounted together. On Mobile this
// also means never doing the feature()/geoPath() computation twice per
// render, same rationale as Web's "evitar... parsear mapas
// innecesariamente."
function CountrySection({ title, coverageLabel, rows, currency, na, colors }: {
  title: string; coverageLabel: string; rows: CountryRow[]; currency: string; na: string; colors: Colors;
}) {
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  return (
    <View style={{ marginBottom: 20 }}>
      <Text style={[styles.subheading, { color: colors.textSub }]}>{title} · {coverageLabel}</Text>
      {sorted.length === 0 ? (
        <Text style={{ color: colors.textSub, fontSize: 12.5 }}>{na}</Text>
      ) : (
        sorted.map((row) => (
          <DistributionRow key={row.country} colors={colors} label={row.country} pct={row.pct_of_asset_class_value} value={row.value} currency={currency} na={na} />
        ))
      )}
    </View>
  );
}

export default function GeographyView({ byCountry, etfCoveragePct, equityCoveragePct, nonApplicableValue, currency, na, t, colors }: Props) {
  const [mode, setMode] = useState<"list" | "map">("list");
  const etfRows = byCountry.filter((r) => r.methodology === "etf_underlying");
  const equityRows = byCountry.filter((r) => r.methodology === "equity_domicile");
  const [mapDataset, setMapDataset] = useState<"etf" | "equity">(etfRows.length > 0 ? "etf" : "equity");
  const activeMapRows = mapDataset === "etf" ? etfRows : equityRows;
  const activeMapLabel = mapDataset === "etf" ? t("portfolio.distribution.geography.etfUnderlying") : t("portfolio.distribution.geography.equityDomicile");
  const activeMapCoverage = mapDataset === "etf" ? etfCoveragePct : equityCoveragePct;

  return (
    <View>
      <SectionHeading colors={colors} icon={<Ionicons name="globe" size={16} color={colors.accentLight} />} title={t("portfolio.distribution.geography.title")} subtitle={undefined} />

      <ModeSwitch
        colors={colors}
        value={mode}
        onChange={setMode}
        options={[
          { key: "list", label: t("portfolio.distribution.positions.modeList") },
          { key: "map", label: t("portfolio.distribution.geography.modeMap") },
        ]}
      />

      {mode === "list" ? (
        <>
          <CountrySection colors={colors} title={t("portfolio.distribution.geography.etfUnderlying")} coverageLabel={fmtPct(etfCoveragePct, na)} rows={etfRows} currency={currency} na={na} />
          <CountrySection colors={colors} title={t("portfolio.distribution.geography.equityDomicile")} coverageLabel={fmtPct(equityCoveragePct, na)} rows={equityRows} currency={currency} na={na} />
        </>
      ) : (
        <View style={{ marginBottom: 20 }}>
          <View style={styles.mapHeader}>
            <Text style={[styles.subheading, { color: colors.textSub, marginBottom: 0 }]}>{activeMapLabel} · {fmtPct(activeMapCoverage, na)}</Text>
          </View>
          <ModeSwitch
            colors={colors}
            value={mapDataset}
            onChange={setMapDataset}
            options={[
              { key: "etf", label: t("portfolio.distribution.geography.etfUnderlyingShort") },
              { key: "equity", label: t("portfolio.distribution.geography.equityDomicileShort") },
            ]}
          />
          {activeMapRows.length === 0 ? (
            <Text style={{ color: colors.textSub, fontSize: 12.5 }}>{na}</Text>
          ) : (
            <WorldMap colors={colors} rows={activeMapRows.map((r) => ({ country: r.country, value: r.value, pct: r.pct_of_asset_class_value }))} currency={currency} na={na} />
          )}
        </View>
      )}

      {nonApplicableValue > 0 && (
        <View style={styles.noteRow}>
          <Ionicons name="information-circle-outline" size={14} color={colors.textSub} style={{ marginTop: 1 }} />
          <Text style={{ flex: 1, color: colors.textSub, fontSize: 12.5, marginLeft: 6, lineHeight: 17 }}>
            {t("portfolio.distribution.geography.nonApplicableNote", { amount: `${currency} $${nonApplicableValue.toLocaleString("es-MX", { maximumFractionDigits: 0 })}` })}
          </Text>
        </View>
      )}

      <View style={{ marginTop: 6 }}>
        <Expandable colors={colors} title={t("portfolio.distribution.geography.whatThisMeansToggle")}>
          <Text style={{ color: colors.textSub, fontSize: 12.5, lineHeight: 18 }}>{t("portfolio.distribution.geography.methodologyNote")}</Text>
        </Expandable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  subheading: { fontSize: 11, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", marginBottom: 10 },
  mapHeader: { marginBottom: 10 },
  noteRow: { flexDirection: "row", alignItems: "flex-start", marginTop: 4, marginBottom: 14 },
});
