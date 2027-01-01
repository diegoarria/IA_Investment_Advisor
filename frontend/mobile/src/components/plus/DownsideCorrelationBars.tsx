// Correlación en caídas: barra horizontal por par + barra de promedio.
// Definición estadística exacta: docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md
// ("Métricas de Portfolio X-Ray" → "Correlación en caídas"). El texto que
// se muestra aquí es la versión en lenguaje simple de esa definición, no
// la fórmula — la fórmula vive solo en el doc de metodología.
//
// Refinamiento 2027-01-01 (Diego: "barras deben representar correctamente
// el signo y magnitud... con jerarquía, no una lista extensa"): la barra
// ahora es DIVERGING (crece desde el centro, verde a la derecha si es
// positivo, rojo a la izquierda si es negativo — misma convención que la
// matriz completa), y la lista ya no muestra todos los pares de entrada:
// primero un resumen (promedio + 3 pares destacados), luego un
// "Explorar todas las correlaciones" colapsable con búsqueda/orden/filtro
// — sin eliminar ningún par, los controles solo cambian qué se muestra.
import React, { useMemo, useState } from "react";
import { View, Text, TouchableOpacity, TextInput } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { InsufficientDataNote } from "./DemoBadge";
import type { CorrelationPair } from "./CorrelationList";
import type { Colors } from "../../lib/ThemeContext";

function DivergingBar({ label, value, insufficient, lowConfidence, emphasized, colors, maxAbs }: {
  label: string; value: number | null; insufficient?: boolean; lowConfidence?: boolean; emphasized?: boolean; colors: Colors; maxAbs: number;
}) {
  if (value === null || insufficient) {
    return (
      <View style={{ marginBottom: 10 }}>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.text, marginBottom: 4 }}>{label}</Text>
        <InsufficientDataNote colors={colors} />
      </View>
    );
  }
  const widthPct = Math.max(2, Math.min(50, (Math.abs(value) / maxAbs) * 50));
  const barColor = value < 0 ? colors.down : colors.accentLight;
  return (
    <View style={{ marginBottom: 10 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.text }}>{label}</Text>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: barColor }}>{value > 0 ? "+" : ""}{value.toFixed(2)}</Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.cardElevated, overflow: "hidden", flexDirection: "row" }}>
        <View style={{ width: "50%", height: "100%", alignItems: "flex-end" }}>
          {value < 0 && <View style={{ width: `${widthPct}%`, height: "100%", backgroundColor: barColor, opacity: emphasized ? 1 : lowConfidence ? 0.5 : 0.85 }} />}
        </View>
        <View style={{ width: "50%", height: "100%" }}>
          {value >= 0 && <View style={{ width: `${widthPct}%`, height: "100%", backgroundColor: barColor, opacity: emphasized ? 1 : lowConfidence ? 0.5 : 0.85 }} />}
        </View>
      </View>
    </View>
  );
}

type DownsidePairWithConfidence = CorrelationPair & { lowConfidence?: boolean; insufficientData?: boolean };
type Filter = "all" | "positive" | "negative" | "near_zero";
type Sort = "desc" | "asc";

export function DownsideCorrelationBars({
  pairs, average, preliminary, computedPairs, totalPairs, colors,
}: {
  pairs: DownsidePairWithConfidence[];
  average: number | null;
  preliminary?: boolean;
  computedPairs?: number;
  totalPairs?: number;
  colors: Colors;
}) {
  const [exploring, setExploring] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("desc");

  const maxAbs = Math.max(0.1, ...pairs.map((p) => Math.abs(p.value ?? 0)), Math.abs(average ?? 0));
  const valid = pairs.filter((p) => !p.insufficientData && p.value !== null) as (DownsidePairWithConfidence & { value: number })[];
  const topPositive = valid.length ? valid.reduce((best, p) => (p.value > best.value ? p : best)) : null;
  const negatives = valid.filter((p) => p.value < 0);
  const mostNegative = negatives.length ? negatives.reduce((worst, p) => (p.value < worst.value ? p : worst)) : null;
  const nearZero = valid.length ? valid.reduce((closest, p) => (Math.abs(p.value) < Math.abs(closest.value) ? p : closest)) : null;

  const filtered = useMemo(() => {
    let list = pairs;
    if (query.trim()) {
      const q = query.trim().toUpperCase();
      list = list.filter((p) => `${p.a} ${p.b}`.toUpperCase().includes(q));
    }
    if (filter === "positive") list = list.filter((p) => p.value !== null && p.value > 0.1);
    if (filter === "negative") list = list.filter((p) => p.value !== null && p.value < -0.1);
    if (filter === "near_zero") list = list.filter((p) => p.value !== null && Math.abs(p.value) <= 0.1);
    return [...list].sort((a, b) => {
      const av = a.value ?? -Infinity, bv = b.value ?? -Infinity;
      return sort === "desc" ? bv - av : av - bv;
    });
  }, [pairs, query, filter, sort]);

  return (
    <View>
      <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>
        Correlación en caídas
      </Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textSub, marginBottom: 12 }}>
        Mide si tus activos tienden a caer juntos específicamente en los meses en que
        el mercado estuvo a la baja — aunque en promedio no parezcan muy correlacionados.
        Un valor alto aquí significa menos protección real en una crisis.
      </Text>

      <DivergingBar label="Promedio del portafolio" value={average} emphasized colors={colors} maxAbs={maxAbs} />
      {totalPairs !== undefined && totalPairs > 0 && (
        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginBottom: 6 }}>
          {average !== null
            ? `${computedPairs} de ${totalPairs} pares pudieron calcularse con suficiente historial de caídas.`
            : `Ningún par tuvo al menos 2 meses de caída del mercado en común (0 de ${totalPairs}) — se necesita más historial compartido para mostrar un promedio.`}
        </Text>
      )}
      {preliminary && average !== null && (
        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginBottom: 6 }}>
          Preliminar: calculado con menos meses de caída de los ideales para máxima confianza. Mejora conforme se acumule más historial.
        </Text>
      )}

      {(topPositive || mostNegative || nearZero) && (
        <View style={{ marginBottom: 8 }}>
          {topPositive && <DivergingBar label={`↑ ${topPositive.a} · ${topPositive.b}`} value={topPositive.value} colors={colors} maxAbs={maxAbs} />}
          {mostNegative && <DivergingBar label={`↓ ${mostNegative.a} · ${mostNegative.b}`} value={mostNegative.value} colors={colors} maxAbs={maxAbs} />}
          {nearZero && !(nearZero.a === topPositive?.a && nearZero.b === topPositive?.b) && !(nearZero.a === mostNegative?.a && nearZero.b === mostNegative?.b) && (
            <DivergingBar label={`≈0 ${nearZero.a} · ${nearZero.b}`} value={nearZero.value} colors={colors} maxAbs={maxAbs} />
          )}
        </View>
      )}

      <TouchableOpacity onPress={() => setExploring((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.accent }}>Explorar todas las correlaciones ({pairs.length})</Text>
        <Ionicons name={exploring ? "chevron-up" : "chevron-down"} size={14} color={colors.accent} />
      </TouchableOpacity>

      {exploring && (
        <View style={{ marginTop: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.cardElevated, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 8 }}>
            <Ionicons name="search" size={13} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Buscar ticker…"
              placeholderTextColor={colors.textMuted}
              style={{ flex: 1, fontSize: 12, color: colors.text, padding: 0 }}
            />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
            <TouchableOpacity
              onPress={() => setSort((s) => (s === "desc" ? "asc" : "desc"))}
              style={{ paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.cardElevated, borderWidth: 1, borderColor: colors.border }}
            >
              <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.textSub }}>{sort === "desc" ? "Mayor → menor" : "Menor → mayor"}</Text>
            </TouchableOpacity>
            {([["all", "Todas"], ["positive", "Positivas"], ["negative", "Negativas"], ["near_zero", "Cerca de 0"]] as [Filter, string][]).map(([key, label]) => {
              const isActive = filter === key;
              return (
                <TouchableOpacity
                  key={key}
                  onPress={() => setFilter(key)}
                  style={{ paddingHorizontal: 9, paddingVertical: 6, borderRadius: 8, backgroundColor: isActive ? colors.accent : colors.cardElevated, borderWidth: 1, borderColor: isActive ? colors.accent : colors.border }}
                >
                  <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: isActive ? colors.bg : colors.textSub }}>{label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {filtered.length === 0 ? (
            <Text style={{ fontSize: 11, color: colors.textMuted }}>Ningún par coincide con este filtro/búsqueda.</Text>
          ) : (
            filtered.map((p) => (
              <DivergingBar key={`${p.a}-${p.b}`} label={`${p.a} · ${p.b}`} value={p.value} insufficient={p.insufficientData} lowConfidence={p.lowConfidence} colors={colors} maxAbs={maxAbs} />
            ))
          )}
        </View>
      )}
    </View>
  );
}
