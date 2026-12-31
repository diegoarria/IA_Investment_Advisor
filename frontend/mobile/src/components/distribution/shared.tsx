// Portafolio → Distribución — rediseño premium Mobile (2026-12-09).
// Mirrors frontend/web/src/components/portfolio/distribution/shared.tsx
// one-to-one in intent (same tokens via colors.accentLight === web's
// --brand-green-l, same visual language) — a native React Native
// implementation, not a web view or a compressed port. No shared package
// exists between the two apps, so these primitives are reimplemented
// here rather than imported; the financial math they display (weights,
// values, concentration) is never recomputed, only formatted.
import React, { useState } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import StockAvatar from "../StockAvatar";
import type { Colors } from "../../lib/ThemeContext";

export function fmtMoney(n: number | null | undefined, currency: string, na: string): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return na;
  return new Intl.NumberFormat("es-MX", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
}

export function fmtPct(n: number | null | undefined, na: string, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return na;
  return `${n.toFixed(digits)}%`;
}

// Four-up indicator strip. 2x2 grid on narrow phones (comfortable touch
// targets, no cramped 4-across row), a single row once there's room —
// matches the brief's "disposición móvil legible" instead of just
// shrinking Web's 4-column strip.
export function IndicatorStrip({ items, colors }: { items: { label: string; value: string; sub?: string }[]; colors: Colors }) {
  return (
    <View style={[styles.indicatorGrid, { borderColor: colors.border }]}>
      {items.map((it, i) => (
        <View key={i} style={[styles.indicatorCell, { backgroundColor: colors.bg, borderColor: colors.border }]}>
          <Text style={[styles.indicatorValue, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit>{it.value}</Text>
          <Text style={[styles.indicatorLabel, { color: colors.textSub }]}>{it.label}</Text>
          {!!it.sub && <Text style={[styles.indicatorSub, { color: colors.textMuted }]}>{it.sub}</Text>}
        </View>
      ))}
    </View>
  );
}

// One proportional row — logo, name/ticker, value, %, bar. Shared visual
// grammar across Posiciones/Sectores/Geografía, same as Web's
// DistributionRow. Minimum ~52px touch target height (comfortable tap
// area per the brief's "targets táctiles cómodos").
export function DistributionRow({
  avatarTicker, label, sublabel, pct, value, currency, na, onPress, rightMeta, colors,
}: {
  avatarTicker?: string; label: string; sublabel?: string; pct: number | null; value: number | null;
  currency: string; na: string; onPress?: () => void; rightMeta?: React.ReactNode; colors: Colors;
}) {
  const widthPct = pct !== null ? Math.max(1.5, Math.min(100, pct)) : 0;
  const Wrapper: any = onPress ? TouchableOpacity : View;
  return (
    <Wrapper onPress={onPress} activeOpacity={0.7} style={styles.row}>
      <View style={styles.rowTop}>
        {avatarTicker && <StockAvatar ticker={avatarTicker} size={30} />}
        <View style={{ flex: 1, marginLeft: avatarTicker ? 10 : 0, minWidth: 0 }}>
          <View style={styles.rowTopInner}>
            <Text style={[styles.rowLabel, { color: colors.text }]} numberOfLines={1}>{label}</Text>
            <Text style={[styles.rowPct, { color: colors.text }]}>{fmtPct(pct, na)}</Text>
          </View>
          {!!sublabel && <Text style={[styles.rowSublabel, { color: colors.textMuted }]}>{sublabel}</Text>}
        </View>
      </View>
      <View style={styles.rowBottom}>
        <View style={[styles.barTrack, { backgroundColor: colors.bgRaised }]}>
          <View style={[styles.barFill, { width: `${widthPct}%`, backgroundColor: colors.accentLight }]} />
        </View>
        <Text style={[styles.rowValue, { color: colors.textSub }]}>{fmtMoney(value, currency, na)}</Text>
        {rightMeta}
      </View>
    </Wrapper>
  );
}

export function SectionHeading({ icon, title, subtitle, colors }: { icon: React.ReactNode; title: string; subtitle?: string; colors: Colors }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {icon}
        <Text style={[styles.sectionTitle, { color: colors.text }]}>{title}</Text>
      </View>
      {!!subtitle && <Text style={[styles.sectionSubtitle, { color: colors.textSub }]}>{subtitle}</Text>}
    </View>
  );
}

export function ModeSwitch<T extends string>({ value, onChange, options, colors }: {
  value: T; onChange: (v: T) => void; options: { key: T; label: string }[]; colors: Colors;
}) {
  return (
    <View style={[styles.modeSwitch, { backgroundColor: colors.bgRaised }]}>
      {options.map((o) => (
        <TouchableOpacity
          key={o.key}
          onPress={() => onChange(o.key)}
          activeOpacity={0.8}
          style={[styles.modeSwitchBtn, value === o.key && { backgroundColor: colors.accentLight }]}
        >
          <Text style={[styles.modeSwitchLabel, { color: value === o.key ? "#04140c" : colors.textSub }]}>{o.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

// Generic "see more" toggle — same pattern already used elsewhere in
// this app (app/etf/[ticker].tsx), equivalent to Web's
// <ExpandableSection>. Previously duplicated inline inside both
// SectorsView and GeographyView; consolidated here.
export function Expandable({ title, colors, children }: { title: string; colors: Colors; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <TouchableOpacity onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }} activeOpacity={0.7}>
        <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={14} color={colors.textMuted} />
        <Text style={{ fontSize: 13, fontFamily: "DMSans_700Bold", color: colors.textMuted }}>{title}</Text>
      </TouchableOpacity>
      {open && <View style={{ marginTop: 10 }}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  indicatorGrid: { flexDirection: "row", flexWrap: "wrap", borderRadius: 16, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth, marginBottom: 16 },
  indicatorCell: { width: "50%", paddingHorizontal: 14, paddingVertical: 12, borderWidth: StyleSheet.hairlineWidth },
  indicatorValue: { fontSize: 19, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3 },
  indicatorLabel: { fontSize: 11, fontFamily: "DMSans_700Bold", marginTop: 3 },
  indicatorSub: { fontSize: 10.5, marginTop: 1 },
  row: { paddingVertical: 10, minHeight: 52 },
  rowTop: { flexDirection: "row", alignItems: "center", marginBottom: 6 },
  rowTopInner: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 8 },
  rowLabel: { fontSize: 13.5, fontFamily: "DMSans_700Bold", flexShrink: 1 },
  rowPct: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  rowSublabel: { fontSize: 11, marginTop: 1 },
  rowBottom: { flexDirection: "row", alignItems: "center", gap: 8 },
  barTrack: { flex: 1, height: 6, borderRadius: 3, overflow: "hidden" },
  barFill: { height: 6, borderRadius: 3 },
  rowValue: { fontSize: 11.5, fontVariant: ["tabular-nums"] },
  sectionTitle: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.2 },
  sectionSubtitle: { fontSize: 12.5, marginTop: 4, lineHeight: 17 },
  modeSwitch: { flexDirection: "row", borderRadius: 12, padding: 3, gap: 2, alignSelf: "flex-start", marginBottom: 14 },
  modeSwitchBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9 },
  modeSwitchLabel: { fontSize: 12, fontFamily: "DMSans_800ExtraBold" },
});
