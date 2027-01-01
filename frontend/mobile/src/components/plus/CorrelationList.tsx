// Matriz de correlación completa, adaptada a mobile: una matriz NxN no
// cabe bien en una pantalla angosta, así que se muestra como una lista
// de pares con un chip de color (magnitud, rampa secuencial) + el valor
// exacto siempre visible como texto — nunca solo color (regla dataviz:
// la identidad/magnitud nunca va solo en color).
import React from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { correlationColor } from "./theme";
import type { Colors } from "../../lib/ThemeContext";

export type CorrelationPair = { a: string; b: string; value: number | null };

// Diego, 2026-12-31: tocar un par debe explicar qué significa esa
// correlación y cómo afecta al portafolio real. `onPairPress`/`selectedPair`
// son opcionales (la matriz de correlación en caídas, que reutiliza un
// componente distinto, no los necesita).
export function CorrelationList({
  pairs, title, helpText, colors, onPairPress, selectedPair,
}: {
  pairs: CorrelationPair[];
  title: string;
  helpText: string;
  colors: Colors;
  onPairPress?: (a: string, b: string) => void;
  selectedPair?: { a: string; b: string } | null;
}) {
  return (
    <View>
      <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>{title}</Text>
      <Text style={{ fontSize: 11, lineHeight: 15, color: colors.textSub, marginBottom: 10 }}>{helpText}</Text>
      {onPairPress && (
        <Text style={{ fontSize: 10, color: colors.textMuted, marginBottom: 8 }}>Toca un par para ver qué significa.</Text>
      )}
      {pairs.map((p) => {
        const isSelected = !!selectedPair && ((selectedPair.a === p.a && selectedPair.b === p.b) || (selectedPair.a === p.b && selectedPair.b === p.a));
        const Row = onPairPress ? TouchableOpacity : View;
        return (
          <Row
            key={`${p.a}-${p.b}`}
            onPress={onPairPress ? () => onPairPress(p.a, p.b) : undefined}
            style={{
              flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              paddingVertical: 9, paddingHorizontal: 10, borderRadius: 10,
              backgroundColor: colors.cardElevated, borderWidth: 1,
              borderColor: isSelected ? colors.accent : colors.border, marginBottom: 6,
            }}
          >
            <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{p.a} · {p.b}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: correlationColor(p.value, colors.down, colors.textMuted) }} />
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, minWidth: 40, textAlign: "right" }}>
                {p.value === null ? "—" : p.value.toFixed(2)}
              </Text>
              {onPairPress && <Ionicons name={isSelected ? "chevron-up" : "chevron-down"} size={14} color={colors.textMuted} />}
            </View>
          </Row>
        );
      })}
    </View>
  );
}
