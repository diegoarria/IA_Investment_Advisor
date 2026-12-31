// Primer patrón de "icono de información → explicación" de toda la app
// (confirmado por la auditoría Fase 1: no existía ninguno antes). Tap en
// el icono expande/colapsa una explicación en línea — deliberadamente NO
// un Modal/Alert nativo: este repo tiene historial real de rechazos de
// App Store por apilamiento de Modal (ver memoria de proyecto), así que
// cualquier interacción nueva de este tipo usa expand-in-place.
import React, { useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { Colors } from "../../lib/ThemeContext";

export function InfoTooltip({ label, text, colors, iconSize = 13 }: { label?: string; text: string; colors: Colors; iconSize?: number }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {label ? <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted }}>{label}</Text> : null}
        <TouchableOpacity
          onPress={() => setOpen((v) => !v)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={label ? `Qué significa ${label}` : "Más información"}
        >
          <Ionicons name={open ? "information-circle" : "information-circle-outline"} size={iconSize} color={colors.textMuted} />
        </TouchableOpacity>
      </View>
      {open && (
        <Text style={{ fontSize: 10.5, lineHeight: 15, color: colors.textSub, marginTop: 4 }}>{text}</Text>
      )}
    </View>
  );
}
