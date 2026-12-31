// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Encabezado + navegación de 7 secciones + tira de progreso — la
// "entrada a una empresa" del Entregable 1. Reemplaza conceptualmente
// RadarHeader + RadarJourneyNav (producción) por una versión que
// resuelve los 3 problemas del brief: acción principal inmediata
// (verdicto de valoración como ancla visual), navegación por
// subrayado animado (no píldoras) + tira de progreso de 7 segmentos,
// y un carrusel de descubrimiento guiado debajo del encabezado.
import React from "react";
import { View, Text, TouchableOpacity, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE, LUX_RADIUS, luxRgba } from "./luxTheme";

export const LUX_SECTIONS = [
  { key: "resumen", label: "Resumen", icon: "grid-outline" as const },
  { key: "negocio", label: "Negocio", icon: "cube-outline" as const },
  { key: "finanzas", label: "Finanzas", icon: "trending-up-outline" as const },
  { key: "lideres", label: "Líderes", icon: "people-outline" as const },
  { key: "industria", label: "Industria", icon: "layers-outline" as const },
  { key: "valuacion", label: "Valuación", icon: "locate-outline" as const },
  { key: "riesgos", label: "Riesgos", icon: "alert-circle-outline" as const },
];
export type LuxSectionKey = typeof LUX_SECTIONS[number]["key"];

// Prototipo de un solo fixture ficticio (NOVA) — rutas planas, sin
// segmento dinámico de ticker (innecesario para esta fase de diseño).
export function luxSectionPath(_ticker: string, key: LuxSectionKey): string {
  return key === "resumen" ? "/subvaluadas/radar-lux" : `/subvaluadas/radar-lux/${key}`;
}

function LuxHeader({
  ticker, companyName, sector, exchange, price, priceChange, priceChangePercent, colors,
}: {
  ticker: string; companyName: string; sector: string; exchange: string;
  price: number; priceChange: number; priceChangePercent: number; colors: LuxColors;
}) {
  const insets = useSafeAreaInsets();
  const up = priceChange >= 0;
  return (
    <View style={{ paddingTop: insets.top + LUX_SPACE.sm, paddingHorizontal: LUX_SPACE.lg, paddingBottom: LUX_SPACE.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: LUX_SPACE.md }}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="chevron-back" size={18} color={colors.text} />
        </TouchableOpacity>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
            <Ionicons name="bookmark-outline" size={16} color={colors.textSub} />
          </View>
          <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
            <Ionicons name="share-outline" size={16} color={colors.textSub} />
          </View>
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.surface2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.borderStrong }}>
          <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 15, color: colors.accent }}>{ticker.slice(0, 2)}</Text>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: LUX_FONT.headline, fontSize: LUX_TYPE.headline, color: colors.text }} numberOfLines={1}>{companyName}</Text>
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 12, color: colors.textSub, marginTop: 1 }} numberOfLines={1}>{ticker} · {exchange} · {sector}</Text>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 17, color: colors.text }}>${price.toFixed(2)}</Text>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: up ? colors.up : colors.down }}>
            {up ? "+" : ""}{priceChange.toFixed(2)} ({up ? "+" : ""}{priceChangePercent.toFixed(2)}%)
          </Text>
        </View>
      </View>
    </View>
  );
}

function LuxNav({ ticker, active, colors }: { ticker: string; active: LuxSectionKey; colors: LuxColors }) {
  const activeIndex = LUX_SECTIONS.findIndex((s) => s.key === active);
  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: LUX_SPACE.lg, gap: LUX_SPACE.lg }}>
        {LUX_SECTIONS.map((s) => {
          const isActive = s.key === active;
          return (
            <TouchableOpacity
              key={s.key}
              onPress={() => { if (!isActive) router.replace(luxSectionPath(ticker, s.key) as any); }}
              style={{ alignItems: "center", paddingBottom: 10, flexShrink: 0 }}
            >
              <Ionicons name={s.icon} size={15} color={isActive ? colors.accent : colors.textMuted} style={{ marginBottom: 4 }} />
              <Text numberOfLines={1} style={{ fontFamily: isActive ? LUX_FONT.title : LUX_FONT.body, fontSize: 12.5, color: isActive ? colors.text : colors.textMuted }}>
                {s.label}
              </Text>
              <View style={{ height: 2, width: "100%", marginTop: 6, borderRadius: 1, backgroundColor: isActive ? colors.accent : "transparent" }} />
            </TouchableOpacity>
          );
        })}
      </ScrollView>
      {/* Tira de progreso opcional — 7 segmentos, llenos hasta la sección actual. */}
      <View style={{ flexDirection: "row", gap: 3, paddingHorizontal: LUX_SPACE.lg, marginBottom: LUX_SPACE.sm }}>
        {LUX_SECTIONS.map((s, i) => (
          <View key={s.key} style={{ flex: 1, height: 2.5, borderRadius: 2, backgroundColor: i <= activeIndex ? colors.accent : colors.border }} />
        ))}
      </View>
    </View>
  );
}

export function LuxShell({
  ticker, companyName, sector, exchange, price, priceChange, priceChangePercent, active, colors, children,
}: {
  ticker: string; companyName: string; sector: string; exchange: string;
  price: number; priceChange: number; priceChangePercent: number;
  active: LuxSectionKey; colors: LuxColors; children: React.ReactNode;
}) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LuxHeader ticker={ticker} companyName={companyName} sector={sector} exchange={exchange} price={price} priceChange={priceChange} priceChangePercent={priceChangePercent} colors={colors} />
      <LuxNav ticker={ticker} active={active} colors={colors} />
      <ScrollView contentContainerStyle={{ paddingBottom: 48 }}>{children}</ScrollView>
    </View>
  );
}

/** Carrusel de descubrimiento guiado — Entregable 1: "accesos directos
 * a información relevante". Cada tarjeta resume UN dato real de una
 * sección distinta y navega directo a ella al tocarla. */
export function LuxDiscoveryCarousel({ ticker, items, colors }: {
  ticker: string;
  items: { section: LuxSectionKey; icon: keyof typeof Ionicons.glyphMap; tint: string; headline: string; caption: string }[];
  colors: LuxColors;
}) {
  return (
    <View style={{ marginTop: LUX_SPACE.md }}>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, letterSpacing: 0.8, textTransform: "uppercase", color: colors.textMuted, marginHorizontal: LUX_SPACE.lg, marginBottom: LUX_SPACE.sm }}>
        Para empezar
      </Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: LUX_SPACE.lg, gap: LUX_SPACE.md }}>
        {items.map((it, i) => (
          <TouchableOpacity
            key={i}
            onPress={() => router.push(luxSectionPath(ticker, it.section) as any)}
            style={{ width: 200, backgroundColor: colors.surface1, borderRadius: LUX_RADIUS.lg, borderWidth: 1, borderColor: luxRgba(it.tint, 0.3), padding: LUX_SPACE.md }}
          >
            <View style={{ width: 30, height: 30, borderRadius: 9, backgroundColor: luxRgba(it.tint, 0.16), alignItems: "center", justifyContent: "center", marginBottom: LUX_SPACE.sm }}>
              <Ionicons name={it.icon} size={15} color={it.tint} />
            </View>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13.5, color: colors.text, lineHeight: 18 }} numberOfLines={3}>{it.headline}</Text>
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11.5, color: colors.textMuted, marginTop: 4 }} numberOfLines={1}>{it.caption}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}
