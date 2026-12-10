import React, { useMemo, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import Svg, { Rect, Text as SvgText, G } from "react-native-svg";
import { squarify } from "../../lib/treemapLayout";
import { fmtMoney, fmtPct } from "./shared";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

type TreemapPosition = { ticker: string; name: string | null; weight_pct: number; market_value: number };

const VB_W = 400;
const VB_H = 320;
const BOX_HEIGHT = 300;

// Same shading rule as Web (frontend/web/.../PositionsTreemap.tsx):
// every block is the SAME brand color, only opacity varies with real
// weight — never a decorative multi-color palette, and the shading
// itself is never fine enough to be mistaken for a precise number (the
// brief's own "no deben inducir a interpretaciones financieras
// incorrectas" — the real % is always in the label and the tap detail,
// never only implied by shade).
function shadeForWeight(pct: number): number {
  if (pct >= 15) return 1;
  if (pct >= 8) return 0.82;
  if (pct >= 3) return 0.64;
  return 0.46;
}

export default function PositionsTreemap({ positions, currency, na, colors }: {
  positions: TreemapPosition[]; currency: string; na: string; colors: Colors;
}) {
  const [selected, setSelected] = useState<string | null>(null);

  // Mirrors Web's fix (2026-12-09 QA pass): a position whose weight
  // rounds to 0.00% must still get a (thin) block — squarify drops any
  // item whose sizing value is exactly 0, which would otherwise make it
  // silently disappear from the Treemap while it's still visible in the
  // List. The floor is display-sizing only; the LABEL always reads the
  // real, unfloored weight_pct via `pos` below.
  const rects = useMemo(
    () => squarify(positions.map((p) => ({ id: p.ticker, value: Math.max(p.weight_pct, 0.01) })), VB_W, VB_H),
    [positions]
  );
  const byTicker = useMemo(() => new Map(positions.map((p) => [p.ticker, p])), [positions]);
  const selectedPos = selected ? byTicker.get(selected) ?? null : null;

  if (rects.length === 0) return null;

  return (
    <View>
      <View style={[styles.mapBox, { backgroundColor: colors.bgRaised }]}>
        <Svg viewBox={`0 0 ${VB_W} ${VB_H}`} width="100%" height={BOX_HEIGHT}>
          {rects.map((r) => {
            const pos = byTicker.get(r.id);
            if (!pos) return null;
            const isSel = selected === r.id;
            const canShowTicker = r.w > 46 && r.h > 20;
            const canShowPct = r.w > 60 && r.h > 34;
            return (
              <G key={r.id} onPress={() => setSelected(isSel ? null : r.id)}>
                <Rect
                  x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)}
                  fill={colors.accentLight} opacity={shadeForWeight(pos.weight_pct)}
                  stroke={isSel ? colors.text : colors.bgRaised} strokeWidth={isSel ? 2 : 1.5}
                  rx={3}
                />
                {canShowTicker && (
                  <SvgText x={r.x + 6} y={r.y + 14} fontSize={11} fontWeight="800" fill="#04140c">
                    {r.id}
                  </SvgText>
                )}
                {canShowPct && (
                  <SvgText x={r.x + 6} y={r.y + 27} fontSize={9.5} fontWeight="600" fill="#04140c" opacity={0.85}>
                    {fmtPct(pos.weight_pct, na)}
                  </SvgText>
                )}
              </G>
            );
          })}
        </Svg>
      </View>

      {selectedPos && (
        <View style={[styles.detail, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <StockAvatar ticker={selectedPos.ticker} size={34} />
          <View style={{ flex: 1, marginLeft: 10, minWidth: 0 }}>
            <Text style={[styles.detailName, { color: colors.text }]} numberOfLines={1}>{selectedPos.name || selectedPos.ticker}</Text>
            <Text style={[styles.detailTicker, { color: colors.textSub }]}>{selectedPos.ticker}</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={[styles.detailPct, { color: colors.text }]}>{fmtPct(selectedPos.weight_pct, na)}</Text>
            <Text style={[styles.detailValue, { color: colors.textSub }]}>{fmtMoney(selectedPos.market_value, currency, na)}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mapBox: { borderRadius: 14, overflow: "hidden" },
  detail: { flexDirection: "row", alignItems: "center", marginTop: 10, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  detailName: { fontSize: 13.5, fontWeight: "700" },
  detailTicker: { fontSize: 12, marginTop: 1 },
  detailPct: { fontSize: 14, fontWeight: "800" },
  detailValue: { fontSize: 12, marginTop: 1 },
});
