// Matriz de correlación completa, adaptada a mobile: una matriz NxN no
// cabe bien en una pantalla angosta, así que se muestra como una lista
// de pares con un chip de color (magnitud, rampa secuencial) + el valor
// exacto siempre visible como texto — nunca solo color (regla dataviz:
// la identidad/magnitud nunca va solo en color).
import React from "react";
import { View, Text } from "react-native";
import { correlationColor } from "./theme";
import { DemoBadge } from "./DemoBadge";
import type { Colors } from "../../lib/ThemeContext";

export type CorrelationPair = { a: string; b: string; value: number | null };

export function CorrelationList({ pairs, title, helpText, colors }: { pairs: CorrelationPair[]; title: string; helpText: string; colors: Colors }) {
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 6 }}>
        <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, flex: 1, marginRight: 8 }}>{title}</Text>
        <DemoBadge colors={colors} />
      </View>
      <Text style={{ fontSize: 11, lineHeight: 15, color: colors.textSub, marginBottom: 10 }}>{helpText}</Text>
      {pairs.map((p) => (
        <View
          key={`${p.a}-${p.b}`}
          style={{
            flexDirection: "row", alignItems: "center", justifyContent: "space-between",
            paddingVertical: 9, paddingHorizontal: 10, borderRadius: 10,
            backgroundColor: colors.cardElevated, borderWidth: 1, borderColor: colors.border, marginBottom: 6,
          }}
        >
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{p.a} · {p.b}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: correlationColor(p.value, colors.down, colors.textMuted) }} />
            <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, minWidth: 40, textAlign: "right" }}>
              {p.value === null ? "—" : p.value.toFixed(2)}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}
