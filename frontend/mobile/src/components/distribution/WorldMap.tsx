import React, { useMemo, useState } from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import Svg, { Path } from "react-native-svg";
import { geoEqualEarth, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import { fmtMoney, fmtPct } from "./shared";
import { resolveMapCountryName } from "../../lib/worldMapCountryNames";
import type { Colors } from "../../lib/ThemeContext";

// Reuses the EXACT same local topojson file as Web (frontend/web/public/
// data/world-countries-50m.json) — copied once into assets/, never
// re-downloaded or re-fetched per the brief's "evitar descargar o
// parsear mapas innecesariamente." d3-geo/topojson-client are pure
// computation (no DOM, no browser APIs), which is exactly why they work
// here: react-simple-maps (Web's library) depends on react-dom and
// can't run in React Native, so Mobile computes the SAME country
// shapes as plain SVG path strings via d3-geo's geoPath (its path
// generator returns a path string when given no canvas context — no
// native binding needed) and renders them with react-native-svg.
const world = require("../../../assets/data/world-countries-50m.json");

type Row = { country: string; value: number; pct: number | null };

const VB_W = 400;
const VB_H = 260;
const BOX_HEIGHT = 240;

export default function WorldMap({ rows, currency, na, colors }: { rows: Row[]; currency: string; na: string; colors: Colors }) {
  const [selected, setSelected] = useState<Row | null>(null);

  // One-time, in-process computation — the topology is a local require()
  // (bundled, already on disk), never fetched over the network on
  // Mobile, so there's no loading state to show for THIS step (unlike
  // Web, which fetches it from /public). Still memoized since
  // feature()+geoPath() over ~250 country geometries is real work worth
  // not repeating on every render.
  const { paths, projection } = useMemo(() => {
    const geo: any = feature(world as any, (world as any).objects.countries);
    const proj = geoEqualEarth().fitSize([VB_W, VB_H], geo);
    const path = geoPath(proj);
    return {
      paths: geo.features.map((f: any) => ({ name: f.properties.name as string, d: path(f) as string })),
      projection: proj,
    };
  }, []);

  const byMapName = new Map(rows.map((r) => [resolveMapCountryName(r.country), r]));
  const maxPct = Math.max(1, ...rows.map((r) => r.pct ?? 0));

  if (paths.length === 0) {
    return (
      <View style={[styles.box, { backgroundColor: colors.bgRaised, alignItems: "center", justifyContent: "center" }]}>
        <ActivityIndicator color={colors.textMuted} />
      </View>
    );
  }

  return (
    <View>
      <View style={[styles.box, { backgroundColor: colors.bgRaised }]}>
        <Svg viewBox={`0 0 ${VB_W} ${VB_H}`} width="100%" height={BOX_HEIGHT}>
          {paths.map(({ name, d }: { name: string; d: string }) => {
            const row = byMapName.get(name);
            const isSelected = selected?.country === row?.country;
            const baseOpacity = row && row.pct !== null ? 0.25 + (row.pct / maxPct) * 0.75 : 0;
            return (
              <Path
                key={name}
                d={d}
                fill={row ? colors.accentLight : colors.border}
                fillOpacity={row ? (isSelected ? Math.min(1, baseOpacity + 0.15) : baseOpacity) : 0.5}
                stroke={colors.bgRaised}
                strokeWidth={0.4}
                onPress={() => row && setSelected(isSelected ? null : row)}
              />
            );
          })}
        </Svg>
      </View>
      <View style={styles.detailSlot}>
        {selected ? (
          <View style={[styles.detail, { backgroundColor: colors.card }]}>
            <Text style={{ color: colors.text, fontSize: 13, fontFamily: "DMSans_700Bold" }}>{selected.country}</Text>
            <Text style={{ color: colors.textSub, fontSize: 12.5, marginTop: 2 }}>{fmtPct(selected.pct, na)} · {fmtMoney(selected.value, currency, na)}</Text>
          </View>
        ) : (
          <Text style={{ color: colors.textMuted, fontSize: 11.5 }}>{na}</Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 14, overflow: "hidden" },
  detailSlot: { marginTop: 8, minHeight: 40, justifyContent: "center" },
  detail: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, alignSelf: "flex-start" },
});
