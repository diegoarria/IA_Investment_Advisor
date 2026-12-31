// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Envoltorio compartido por las 8 rutas de prototipo (entrada + 7
// secciones) — resuelve el theme, el fixture ficticio y el LuxShell
// una sola vez. No depende de ningún hook de red real (useRadarDiagnostic/
// useRadarEditorialContent) — este prototipo es 100% offline, por
// diseño, para poder demostrarlo sin depender del backend.
import React from "react";
import { useTheme } from "../../../lib/ThemeContext";
import { luxColorsFor } from "./luxTheme";
import { LuxShell, LuxSectionKey } from "./LuxShell";
import { luxFixtureDiagnostic as d, LUX_FIXTURE_NOTICE } from "./luxFixture";
import { View, Text } from "react-native";

export function LuxScreen({ active, children }: { active: LuxSectionKey; children: React.ReactNode }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const v = d.valuation!;
  return (
    <LuxShell
      ticker={d.ticker}
      companyName={d.companyName}
      sector={d.sector}
      exchange={d.exchange}
      price={v.currentPrice}
      priceChange={v.currentPriceChange ?? 0}
      priceChangePercent={v.currentPriceChangePercent ?? 0}
      active={active}
      colors={colors}
    >
      <View style={{ marginHorizontal: 16, marginTop: 8, padding: 10, borderRadius: 12, backgroundColor: colors.surface3 }}>
        <Text style={{ fontSize: 11, color: colors.textMuted }}>{LUX_FIXTURE_NOTICE}</Text>
      </View>
      {children}
    </LuxShell>
  );
}
