// "¿Cómo interpretar este análisis?" — elemento educativo pequeño y
// consistente entre Strategy Lab y Portfolio X-Ray (Diego, §6 del brief
// de mejoras UX/financieras). Colapsado por defecto, contenido específico
// de cada pantalla (nunca una explicación genérica repetida).
import React, { useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Colors } from "../../lib/ThemeContext";

export function HowToInterpretPanel({ title = "¿Cómo interpretar este análisis?", body, colors }: { title?: string; body: string; colors: Colors }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, marginBottom: 14, overflow: "hidden" }}>
      <TouchableOpacity
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 10 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
          <Ionicons name="help-circle-outline" size={16} color={colors.accent} />
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text, flex: 1 }}>{title}</Text>
        </View>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.textMuted} />
      </TouchableOpacity>
      {open && (
        <Text style={{ fontSize: 11.5, lineHeight: 17, color: colors.textSub, paddingHorizontal: 12, paddingBottom: 12 }}>{body}</Text>
      )}
    </View>
  );
}
