// Insignia visible obligatoria en cualquier métrica/gráfico de este
// prototipo (Fase 4: "no empieces todavía una implementación financiera
// definitiva" — Diego). Nunca se debe mostrar un número de este módulo
// sin esta insignia cerca, para que no se confunda con un resultado real.
import React from "react";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Colors } from "../../lib/ThemeContext";

export function DemoBadge({ label = "Datos de demostración", colors }: { label?: string; colors: Colors }) {
  return (
    <View style={{
      flexDirection: "row", alignItems: "center", gap: 5,
      alignSelf: "flex-start", paddingHorizontal: 9, paddingVertical: 4,
      borderRadius: 999, borderWidth: 1, borderColor: colors.borderStrong,
      backgroundColor: `${colors.accent}14`,
    }}>
      <Ionicons name="flask-outline" size={11} color={colors.accentLight} />
      <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: colors.accentLight, letterSpacing: 0.2 }}>
        {label}
      </Text>
    </View>
  );
}

export function PlusSectionLabel({ children, colors }: { children: React.ReactNode; colors: Colors }) {
  return (
    <Text style={{
      fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase",
      letterSpacing: 0.4, color: colors.textMuted, marginBottom: 10,
    }}>
      {children}
    </Text>
  );
}

export function PlusCard({ children, tint, colors }: { children: React.ReactNode; tint?: string; colors: Colors }) {
  return (
    <View style={{
      borderRadius: 14, borderWidth: 1, borderColor: tint ? `${tint}55` : colors.border,
      backgroundColor: tint ? `${tint}0d` : colors.card, padding: 12, marginBottom: 10,
    }}>
      {children}
    </View>
  );
}

export function InsufficientDataNote({ text = "Datos insuficientes para este par", colors }: { text?: string; colors: Colors }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Ionicons name="alert-circle-outline" size={12} color={colors.textMuted} />
      <Text style={{ fontSize: 10.5, color: colors.textMuted, fontFamily: "DMSans_600SemiBold" }}>{text}</Text>
    </View>
  );
}
