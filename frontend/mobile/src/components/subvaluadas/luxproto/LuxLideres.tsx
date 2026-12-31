// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Líderes — composición propia: tarjeta hero del CEO (foto/iniciales,
// nombre, cargo, antigüedad, biografía) + fila de equipo directivo.
// Mismo patrón foto→iniciales ya establecido en producción
// (ConocerLiderazgoContent.tsx/ResumenContent.tsx) — nunca una foto
// inventada.
import React, { useState } from "react";
import { View, Text, Image } from "react-native";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE, luxRgba } from "./luxTheme";
import { LuxCard, LuxCtaLink } from "./LuxPrimitives";
import { luxSectionPath } from "./LuxShell";
import { luxFixtureDiagnostic as d, luxFixtureLeadership } from "./luxFixture";
import { router } from "expo-router";

function LuxAvatar({ name, photoUrl, colors, size = 64 }: { name: string; photoUrl?: string | null; colors: LuxColors; size?: number }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return <Image source={{ uri: photoUrl }} onError={() => setFailed(true)} style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1, borderColor: colors.borderStrong }} />;
  }
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.accent, 0.16), borderWidth: 1, borderColor: colors.borderStrong }}>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: size * 0.3, color: colors.accent }}>{initials}</Text>
    </View>
  );
}

const EXEC_TEAM = [
  { name: "Marco Islas", role: "CFO" },
  { name: "Priya Shankar", role: "COO" },
];

export function LuxLideres({ colors }: { colors: LuxColors }) {
  const ceo = luxFixtureLeadership.ceo!;
  return (
    <View>
      <LuxCard colors={colors} elevated>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.accent, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: LUX_SPACE.md }}>Liderazgo</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          <LuxAvatar name={ceo.name!} photoUrl={ceo.photo_url} colors={colors} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 18, color: colors.text }} numberOfLines={1}>{ceo.name}</Text>
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 12.5, color: colors.textSub, marginTop: 2 }}>CEO desde {ceo.since}</Text>
          </View>
        </View>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub, marginTop: LUX_SPACE.md, lineHeight: 19 }}>{ceo.role_explanation}</Text>
        <LuxCtaLink label="Ver análisis completo" tint={colors.accent} onPress={() => router.push(luxSectionPath(d.ticker, "lideres") as any)} />
      </LuxCard>

      <LuxCard colors={colors}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text, marginBottom: LUX_SPACE.md }}>Equipo directivo</Text>
        <View style={{ flexDirection: "row", gap: 10 }}>
          {EXEC_TEAM.map((e) => (
            <View key={e.name} style={{ flex: 1, alignItems: "center", backgroundColor: colors.surface3, borderRadius: LUX_SPACE.md, paddingVertical: LUX_SPACE.md }}>
              <LuxAvatar name={e.name} colors={colors} size={44} />
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.text, marginTop: 6 }} numberOfLines={1}>{e.name}</Text>
              <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textMuted, marginTop: 1 }}>{e.role}</Text>
            </View>
          ))}
        </View>
      </LuxCard>

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
