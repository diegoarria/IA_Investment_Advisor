import React, { useMemo, useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { useRouter } from "expo-router";
import Svg, { Rect, Text as SvgText, G, Image as SvgImage } from "react-native-svg";
import { squarify } from "../../lib/treemapLayout";
import { fmtMoney, fmtPct } from "./shared";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

type TreemapPosition = { ticker: string; name: string | null; weight_pct: number; market_value: number; shares?: number };

const VB_W = 400;
const VB_H = 320;
const BOX_HEIGHT = 300;

// Rediseño 2026-12-18 — mismo cambio que Web (PositionsTreemap.tsx):
// 8 bandas de tono relativas al peso de la posición MÁS GRANDE de ESTE
// portafolio (no un umbral absoluto fijo), así siempre hay variación
// tonal real sin importar qué tan diversificado esté. Un único hue (el
// verde de marca) — nunca se interpreta como rentabilidad o riesgo.
const SHADE_BANDS = [0.3, 0.4, 0.5, 0.58, 0.66, 0.74, 0.85, 1];
function shadeForWeight(pct: number, maxPct: number): number {
  const ratio = maxPct > 0 ? pct / maxPct : 0;
  const idx = Math.min(SHADE_BANDS.length - 1, Math.floor(ratio * SHADE_BANDS.length));
  return SHADE_BANDS[idx];
}

type Tier = "xl" | "lg" | "md" | "sm" | "xs";
function tierFor(w: number, h: number): Tier {
  if (w > 110 && h > 70) return "xl";
  if (w > 70 && h > 50) return "lg";
  if (w > 46 && h > 24) return "md";
  if (w > 30 && h > 16) return "sm";
  return "xs";
}

function parqetLogoUrl(ticker: string): string {
  return `https://assets.parqet.com/logos/symbol/${ticker.replace(".", "-")}?format=png`;
}

export default function PositionsTreemap({ positions, currency, na, colors }: {
  positions: TreemapPosition[]; currency: string; na: string; colors: Colors;
}) {
  const router = useRouter();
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
  const maxWeight = useMemo(() => Math.max(0.01, ...positions.map((p) => p.weight_pct)), [positions]);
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
            const tier = tierFor(r.w, r.h);
            const pad = 5;
            // Solo en bloques grandes: el logo real (no reimplementamos
            // el fallback a iniciales de StockAvatar aquí — react-native-
            // svg no soporta montar componentes RN dentro del árbol SVG,
            // así que en el raro caso de que el logo falle, el bloque
            // simplemente se queda sin logo; el ticker y el % siguen
            // siendo la fuente de verdad, nunca solo el logo).
            const logoSize = tier === "xl" ? 24 : 0;
            return (
              <G key={r.id} onPress={() => setSelected(isSel ? null : r.id)}>
                <Rect
                  x={r.x + 1.5} y={r.y + 1.5} width={Math.max(0, r.w - 3)} height={Math.max(0, r.h - 3)}
                  fill={colors.accentLight} opacity={shadeForWeight(pos.weight_pct, maxWeight)}
                  stroke={isSel ? colors.text : colors.bgRaised} strokeWidth={isSel ? 2.5 : 2}
                  rx={6}
                />
                {logoSize > 0 && (
                  <SvgImage
                    x={r.x + pad} y={r.y + pad} width={logoSize} height={logoSize}
                    href={{ uri: parqetLogoUrl(pos.ticker) }}
                    preserveAspectRatio="xMidYMid slice"
                    opacity={0.95}
                  />
                )}
                {tier !== "xs" && (
                  <SvgText
                    x={r.x + pad} y={r.y + (logoSize > 0 ? pad + logoSize + 13 : pad + 11)}
                    fontSize={tier === "xl" ? 12 : tier === "lg" ? 11 : 9.5} fontWeight="800" fill="#04140c"
                  >
                    {r.id}
                  </SvgText>
                )}
                {(tier === "xl" || tier === "lg") && (
                  <SvgText x={r.x + pad} y={r.y + r.h - 8} fontSize={tier === "xl" ? 10.5 : 9.5} fontWeight="700" fill="#04140c" opacity={0.85}>
                    {fmtPct(pos.weight_pct, na)}
                  </SvgText>
                )}
              </G>
            );
          })}
        </Svg>
      </View>

      {selectedPos && (
        <TouchableOpacity
          onPress={() => router.push(`/stock/${selectedPos.ticker}` as any)}
          activeOpacity={0.75}
          style={[styles.detail, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <StockAvatar ticker={selectedPos.ticker} size={34} />
          <View style={{ flex: 1, marginLeft: 10, minWidth: 0 }}>
            <Text style={[styles.detailName, { color: colors.text }]} numberOfLines={1}>{selectedPos.name || selectedPos.ticker}</Text>
            <Text style={[styles.detailTicker, { color: colors.textSub }]} numberOfLines={1}>
              {selectedPos.ticker}{typeof selectedPos.shares === "number" ? ` · ${selectedPos.shares.toLocaleString()} acciones` : ""}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={[styles.detailPct, { color: colors.text }]}>{fmtPct(selectedPos.weight_pct, na)}</Text>
            <Text style={[styles.detailValue, { color: colors.textSub }]}>{fmtMoney(selectedPos.market_value, currency, na)}</Text>
          </View>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mapBox: { borderRadius: 14, overflow: "hidden" },
  detail: { flexDirection: "row", alignItems: "center", marginTop: 10, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  detailName: { fontSize: 13.5, fontFamily: "DMSans_700Bold" },
  detailTicker: { fontSize: 12, marginTop: 1 },
  detailPct: { fontSize: 14, fontFamily: "DMSans_800ExtraBold" },
  detailValue: { fontSize: 12, marginTop: 1 },
});
