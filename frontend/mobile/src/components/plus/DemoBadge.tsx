// Insignia visible obligatoria en cualquier métrica/gráfico de este
// prototipo (Fase 4: "no empieces todavía una implementación financiera
// definitiva" — Diego). Nunca se debe mostrar un número de este módulo
// sin esta insignia cerca, para que no se confunda con un resultado real.
import React from "react";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { PLUS } from "./theme";

export function DemoBadge({ label = "Datos de demostración" }: { label?: string }) {
  return (
    <View style={{
      flexDirection: "row", alignItems: "center", gap: 5,
      alignSelf: "flex-start", paddingHorizontal: 9, paddingVertical: 4,
      borderRadius: 999, borderWidth: 1, borderColor: PLUS.borderStrong,
      backgroundColor: `${PLUS.accent}14`,
    }}>
      <Ionicons name="flask-outline" size={11} color={PLUS.accentLight} />
      <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: PLUS.accentLight, letterSpacing: 0.2 }}>
        {label}
      </Text>
    </View>
  );
}

export function PlusSectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Text style={{
      fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase",
      letterSpacing: 0.4, color: PLUS.muted, marginBottom: 10,
    }}>
      {children}
    </Text>
  );
}

export function PlusCard({ children, tint }: { children: React.ReactNode; tint?: string }) {
  return (
    <View style={{
      borderRadius: 14, borderWidth: 1, borderColor: tint ? `${tint}55` : PLUS.border,
      backgroundColor: tint ? `${tint}0d` : PLUS.card, padding: 12, marginBottom: 10,
    }}>
      {children}
    </View>
  );
}

export function InsufficientDataNote({ text = "Datos insuficientes para este par" }: { text?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <Ionicons name="alert-circle-outline" size={12} color={PLUS.muted} />
      <Text style={{ fontSize: 10.5, color: PLUS.muted, fontFamily: "DMSans_600SemiBold" }}>{text}</Text>
    </View>
  );
}
