// Nuvos Radar Mobile — "Institutional Luxury" design system. Componentes
// de datos ahora en producción (ver luxTheme.ts para el historial del
// rollout). design/RadarPrimitives.tsx sigue existiendo como el sistema
// anterior, usado solo por lo que todavía no migró a Lux; los tipos
// RadarColors/LuxColors se mantienen separados a propósito.
import React, { useRef, useState } from "react";
import { Animated, Easing, View, Text, TouchableOpacity, Linking, ViewStyle } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE, LUX_RADIUS, luxRgba } from "./luxTheme";
import { parseSources } from "../../../lib/radarEditorialFormat";

export function LuxCard({
  colors, children, style, elevated = false, tint,
}: { colors: LuxColors; children: React.ReactNode; style?: ViewStyle; elevated?: boolean; tint?: string }) {
  return (
    <View
      style={[
        {
          backgroundColor: elevated ? colors.surface2 : colors.surface1,
          borderRadius: LUX_RADIUS.lg,
          borderWidth: 1,
          borderColor: tint ? luxRgba(tint, 0.35) : colors.border,
          padding: LUX_SPACE.lg,
          marginHorizontal: LUX_SPACE.lg,
          marginTop: LUX_SPACE.md,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function LuxSectionLabel({ icon, label, tint, colors }: { icon: keyof typeof Ionicons.glyphMap; label: string; tint: string; colors: LuxColors }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: LUX_SPACE.md }}>
      <View style={{ width: 26, height: 26, borderRadius: 8, backgroundColor: luxRgba(tint, 0.16), alignItems: "center", justifyContent: "center" }}>
        <Ionicons name={icon} size={14} color={tint} />
      </View>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, letterSpacing: 0.8, textTransform: "uppercase", color: colors.textMuted }}>{label}</Text>
    </View>
  );
}

export function LuxBadge({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: LUX_RADIUS.pill, backgroundColor: bg }}>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color }}>{label}</Text>
    </View>
  );
}

export function LuxStatTile({ label, value, deltaLabel, deltaUp, deltaNeutral, colors }: {
  label: string; value: string; deltaLabel?: string; deltaUp?: boolean; deltaNeutral?: boolean; colors: LuxColors;
}) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface3, borderRadius: LUX_RADIUS.md, padding: LUX_SPACE.md }}>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.4 }} numberOfLines={1}>{label}</Text>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: LUX_TYPE.title, color: colors.text, marginTop: 4 }} numberOfLines={1}>{value}</Text>
      {deltaLabel && (
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: deltaNeutral ? colors.textMuted : deltaUp ? colors.up : colors.down, marginTop: 2 }}>{deltaLabel}</Text>
      )}
    </View>
  );
}

/** Fila etiqueta + valor + swatch de color — desglose real por pilar
 * (Score Nuvos), mismo principio que design/RadarPrimitives.tsx's
 * RadarDonutLegend, tipado contra LuxColors. */
export function LuxDonutLegend({ rows, colors }: { rows: { label: string; value: number; color: string }[]; colors: LuxColors }) {
  return (
    <View>
      {rows.map((r) => (
        <View key={r.label} style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: r.color, marginRight: 8 }} />
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 12.5, color: colors.textSub, flex: 1 }}>{r.label}</Text>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.text }}>{Math.round(r.value)}</Text>
        </View>
      ))}
    </View>
  );
}

/** Chips de fuente real (con link cuando lo hay) — mismo parseo
 * (`parseSources`) ya probado desde Fase 3B, reestilizado para Lux. */
export function LuxSourceChips({ raw, colors }: { raw: string | undefined; colors: LuxColors }) {
  if (!raw) return null;
  const sources = parseSources(raw);
  if (sources.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
      {sources.map((s, i) => (
        <TouchableOpacity
          key={i} disabled={!s.url} onPress={() => s.url && Linking.openURL(s.url)}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: LUX_RADIUS.pill, backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="document-text-outline" size={10} color={colors.textSub} />
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub }}>{s.label}</Text>
          {!!s.url && <Ionicons name="open-outline" size={10} color={colors.textMuted} />}
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Dona de proporción real — mismo principio matemático que
 * design/RadarPrimitives.tsx's RadarDonutChart (arco proporcional al
 * valor real, nunca interpolado), tipado contra LuxColors. */
export function LuxDonut({ segments, size = 108, strokeWidth = 14, colors, centerLabel, centerValue }: {
  segments: { value: number; color: string }[]; size?: number; strokeWidth?: number; colors: LuxColors;
  centerLabel?: string; centerValue?: string;
}) {
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  let cumulative = 0;
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute" }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.border} strokeWidth={strokeWidth} fill="none" />
        {segments.map((seg, i) => {
          const pct = Math.max(0, Math.min(100, seg.value)) / 100;
          if (pct <= 0) return null;
          const dash = Math.max(0, c * pct - 2);
          const el = (
            <Circle
              key={i} cx={size / 2} cy={size / 2} r={r}
              stroke={seg.color} strokeWidth={strokeWidth} fill="none"
              strokeDasharray={`${dash} ${c - dash}`} strokeDashoffset={-c * cumulative}
              strokeLinecap="round" rotation={-90} originX={size / 2} originY={size / 2}
            />
          );
          cumulative += pct;
          return el;
        })}
      </Svg>
      {centerValue && (
        <View style={{ alignItems: "center" }}>
          <Text style={{ fontFamily: LUX_FONT.display, fontSize: LUX_TYPE.metric, color: colors.text }}>{centerValue}</Text>
          {centerLabel && <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textMuted, textTransform: "uppercase" }}>{centerLabel}</Text>}
        </View>
      )}
    </View>
  );
}

/** Fila etiqueta + barra horizontal — para pilares de Score y
 * comparación de mercado; `highlight` resalta la fila propia. */
export function LuxBarRow({ label, value, max = 100, color, highlight, colors }: {
  label: string; value: number; max?: number; color: string; highlight?: boolean; colors: LuxColors;
}) {
  return (
    <View style={{ marginBottom: LUX_SPACE.sm + 2 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 5 }}>
        <Text style={{ fontFamily: highlight ? LUX_FONT.title : LUX_FONT.body, fontSize: 13, color: highlight ? colors.text : colors.textSub, flex: 1 }} numberOfLines={1}>{label}</Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text }}>{Math.round(value)}</Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surface3, overflow: "hidden" }}>
        <View style={{ height: "100%", width: `${Math.max(0, Math.min(100, (value / max) * 100))}%`, backgroundColor: color, borderRadius: 3 }} />
      </View>
    </View>
  );
}

/** Barra Cons./Base/Optim. con marcador "Hoy $X" flotante — mismo
 * componente visual que ya construimos para ResumenContent.tsx (Mobile
 * producción), reestilizado para el sistema Lux. */
export function LuxScenarioBar({ conservative, base, optimistic, price, colors }: {
  conservative: number; base: number; optimistic: number; price: number; colors: LuxColors;
}) {
  const min = Math.min(conservative, base, optimistic, price);
  const max = Math.max(conservative, base, optimistic, price);
  const span = max - min || 1;
  const pctOf = (v: number) => ((v - min) / span) * 100;
  const priceLeft = Math.max(0, Math.min(96, pctOf(price)));
  return (
    <View style={{ marginTop: 28 }}>
      <View style={{ height: 22 }}>
        <View style={{ position: "absolute", top: 0, left: `${priceLeft}%`, transform: [{ translateX: -24 }] }}>
          <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: LUX_RADIUS.pill, backgroundColor: colors.text }}>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.bg }}>Hoy ${price.toFixed(2)}</Text>
          </View>
        </View>
      </View>
      <View style={{ height: 8, borderRadius: 4, overflow: "hidden", flexDirection: "row" }}>
        <View style={{ flex: 1, backgroundColor: colors.down, opacity: 0.4 }} />
        <View style={{ flex: 1, backgroundColor: colors.accent, opacity: 0.55 }} />
      </View>
      <View style={{ height: 14, justifyContent: "center" }}>
        <View style={{ position: "absolute", width: 3, height: 14, borderRadius: 2, backgroundColor: colors.text, left: `${priceLeft}%` }} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub }}>Cons. ${conservative.toFixed(0)}</Text>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub }}>Base ${base.toFixed(0)}</Text>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub }}>Optim. ${optimistic.toFixed(0)}</Text>
      </View>
    </View>
  );
}

export function LuxCtaLink({ label, tint, onPress }: { label: string; tint: string; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: LUX_SPACE.md }}>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: tint }}>{label}</Text>
      <Ionicons name="arrow-forward" size={14} color={tint} />
    </TouchableOpacity>
  );
}

export function LuxEmptyState({ icon, tint, title, subtitle, colors, onRetry, retryLabel = "Reintentar" }: {
  icon: keyof typeof Ionicons.glyphMap; tint?: string; title: string; subtitle: string; colors: LuxColors; onRetry?: () => void; retryLabel?: string;
}) {
  return (
    <View style={{ alignItems: "center", paddingVertical: LUX_SPACE.xxl, paddingHorizontal: LUX_SPACE.xl }}>
      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.surface2, alignItems: "center", justifyContent: "center", marginBottom: LUX_SPACE.md }}>
        <Ionicons name={icon} size={24} color={tint ?? colors.textMuted} />
      </View>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, textAlign: "center" }}>{title}</Text>
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textMuted, textAlign: "center", marginTop: 4 }}>{subtitle}</Text>
      {onRetry && <View style={{ marginTop: 18 }}><LuxButton label={retryLabel} onPress={onRetry} colors={colors} /></View>}
    </View>
  );
}

/** Botón primario — siempre el verde de marca (nunca el dorado, que
 * queda reservado para cifras hero), mismo criterio que
 * design/RadarPrimitives.tsx's RadarButton. */
export function LuxButton({ label, onPress, colors, disabled }: { label: string; onPress: () => void; colors: LuxColors; disabled?: boolean }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} activeOpacity={0.85} style={{ opacity: disabled ? 0.5 : 1 }}>
      <LinearGradient
        colors={[colors.accent, colors.accentDeep]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={{ borderRadius: LUX_RADIUS.md, paddingHorizontal: 20, paddingVertical: 12, alignItems: "center" }}
      >
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: LUX_TYPE.body, color: "#04140c" }}>{label}</Text>
      </LinearGradient>
    </TouchableOpacity>
  );
}

/** Control de expandir/colapsar estandarizado — mismo patrón que
 * design/RadarPrimitives.tsx's RadarExpandRow, reestilizado para Lux. */
export function LuxExpandRow({ label = "Quiero entenderlo mejor", colors, children }: { label?: string; colors: LuxColors; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
      <TouchableOpacity onPress={() => setOpen((o) => !o)} activeOpacity={0.7} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: LUX_TYPE.body, color: colors.text }}>{label}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.textMuted} />
      </TouchableOpacity>
      {open && <View style={{ marginTop: 12 }}>{children}</View>}
    </View>
  );
}

/** Flujo vertical de pasos conectados por una flecha — mismo patrón que
 * design/RadarPrimitives.tsx's RadarFlowSteps. */
export function LuxFlowSteps({ steps, colors }: { steps: { label?: string; text: string }[]; colors: LuxColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      {steps.map((step, i) => (
        <View key={i}>
          <View style={{ borderRadius: LUX_RADIUS.md, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: colors.accentSoft, borderWidth: 1, borderColor: luxRgba(colors.accent, 0.3) }}>
            {!!step.label && <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub, textTransform: "uppercase", marginBottom: 2 }}>{step.label}</Text>}
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text, lineHeight: 18 }}>{step.text}</Text>
          </View>
          {i < steps.length - 1 && <Text style={{ textAlign: "center", color: colors.textSub, marginVertical: 2 }}>↓</Text>}
        </View>
      ))}
    </View>
  );
}

/** Comparación de barras horizontales con un máximo compartido entre
 * filas (nunca cada fila normalizada a su propio 100) — mismo patrón
 * que design/RadarPrimitives.tsx's RadarBarComparison. `highlight` marca
 * la fila de la propia empresa. */
export function LuxBarComparison({ rows, colors }: { rows: { label: string; value: number; highlight?: boolean }[]; colors: LuxColors }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row, i) => (
        <View key={i}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
            <Text numberOfLines={1} style={{ fontFamily: row.highlight ? LUX_FONT.title : LUX_FONT.body, fontSize: LUX_TYPE.body, color: row.highlight ? colors.text : colors.textSub, flex: 1, marginRight: 8 }}>{row.label}</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: LUX_TYPE.body, color: colors.text }}>{row.value.toFixed(0)}%</Text>
          </View>
          <View style={{ height: 7, borderRadius: 4, backgroundColor: colors.surface3, overflow: "hidden" }}>
            <View style={{ height: "100%", width: `${Math.min(100, (row.value / max) * 100)}%`, backgroundColor: row.highlight ? colors.accent : colors.textMuted, borderRadius: 4 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Barras verticales agrupadas (hasta 2 series) — mismo patrón que
 * design/RadarPrimitives.tsx's RadarGroupedBars, solo años/valores
 * reales, nunca interpolados. */
export function LuxGroupedBars({ categories, series, colors }: {
  categories: string[]; series: { values: (number | null)[]; color: string }[]; colors: LuxColors;
}) {
  const allVals = series.flatMap((s) => s.values).filter((v): v is number => v != null);
  const max = Math.max(...allVals, 1);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10, height: 100 }}>
      {categories.map((cat, ci) => (
        <View key={cat} style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, justifyContent: "center", width: "100%", flex: 1 }}>
            {series.map((s, si) => {
              const v = s.values[ci];
              if (v == null) return <View key={si} style={{ width: `${80 / series.length}%` }} />;
              return (
                <View key={si} style={{ width: `${80 / series.length}%`, height: Math.max(4, (v / max) * 82), backgroundColor: s.color, borderRadius: 3 }} />
              );
            })}
          </View>
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 10.5, color: colors.textSub, marginTop: 4 }}>{cat}</Text>
        </View>
      ))}
    </View>
  );
}

/** Bloque "skeleton" con pulso de opacidad — mismo patrón que
 * design/RadarPrimitives.tsx's RadarSkeletonBlock. */
export function LuxSkeletonBlock({ colors, height = 16, width = "100%", radius = 8, style }: {
  colors: LuxColors; height?: number; width?: number | string; radius?: number; style?: ViewStyle;
}) {
  const pulse = useRef(new Animated.Value(0.4)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.4, duration: 650, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return <Animated.View style={[{ height, width, borderRadius: radius, backgroundColor: colors.surface3, opacity: pulse }, style]} />;
}

/** Pantalla completa de carga tipo skeleton — mismo patrón que
 * design/RadarPrimitives.tsx's RadarLoadingSkeleton. */
export function LuxLoadingSkeleton({ colors }: { colors: LuxColors }) {
  return (
    <View style={{ paddingTop: 8 }}>
      <View style={{ marginHorizontal: LUX_SPACE.lg, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <LuxSkeletonBlock colors={colors} height={52} width={52} radius={26} />
        <View style={{ flex: 1, gap: 8 }}>
          <LuxSkeletonBlock colors={colors} height={16} width="70%" />
          <LuxSkeletonBlock colors={colors} height={12} width="45%" />
        </View>
      </View>
      <LuxSkeletonBlock colors={colors} height={110} radius={22} style={{ marginHorizontal: LUX_SPACE.lg, marginTop: 20 }} />
      <LuxSkeletonBlock colors={colors} height={140} radius={22} style={{ marginHorizontal: LUX_SPACE.lg, marginTop: 14 }} />
    </View>
  );
}
