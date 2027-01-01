// Nuvos Plus — "Correlation Intelligence" (2026-12-31, Diego: rediseño
// completo del apartado educativo de correlación — experiencia premium de
// 4 módulos, NO otro tooltip/modal/tarjeta con párrafos). Ruta dedicada
// (nunca un Modal nativo — este repo tiene historial real de rechazos de
// App Store por apilamiento de Modal/Alert, ver InfoTooltip.tsx), con su
// propia paleta institucional oscura (reutilizada de Nuvos Radar, no
// inventada para esta pantalla — ver CorrelationIntelligenceModules.tsx).
// Obtiene sus propios datos del mismo endpoint que Portfolio X-Ray
// (GET /api/portfolio-exposure/correlation/{id}) — nunca recalcula nada,
// solo presenta lo que el backend ya interpretó.
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { portfolioExposureApi } from "../../src/lib/api";
import { CI, ScaleModule, InterpretModule, PortfolioModule, type ReferenceScaleRow, type PairInsight } from "../../src/components/plus/CorrelationIntelligenceModules";
import CorrelationScatterModule from "../../src/components/plus/CorrelationScatterModule";

const MODULES = ["01 · Escala", "02 · Números", "03 · Movimiento", "04 · Portafolio"];

type CorrelationResponse = {
  correlation_education: { reference_scale: ReferenceScaleRow[] } | null;
  correlation_insights: { pairs: PairInsight[] } | null;
  analysis_period: { start: string; end: string } | null;
};

export default function CorrelationIntelligenceScreen() {
  const params = useLocalSearchParams<{ module?: string; pair?: string }>();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<CorrelationResponse | null>(null);
  const [active, setActive] = useState(params.module ? Number(params.module) : 0);

  const load = useCallback(() => {
    setLoading(true);
    portfolioExposureApi.getCorrelation("default")
      .then((res: any) => setData(res.data))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const scale = data?.correlation_education?.reference_scale ?? [];
  const orderedScale = [...scale].sort((a, b) => b.value - a.value);
  const pairs = data?.correlation_insights?.pairs ?? [];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: CI.bg }} edges={["top", "left", "right"]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: CI.border }}>
        <TouchableOpacity onPress={() => router.back()} style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="chevron-back" size={22} color={CI.text} />
        </TouchableOpacity>
        <View>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 1, color: CI.accentLight, textAlign: "center" }}>Nuvos Plus</Text>
          <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: CI.text }}>Correlation Intelligence</Text>
        </View>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ borderBottomWidth: 1, borderColor: CI.border }} contentContainerStyle={{ paddingHorizontal: 10, paddingTop: 10 }}>
        {MODULES.map((m, i) => (
          <TouchableOpacity
            key={m}
            onPress={() => setActive(i)}
            style={{ paddingHorizontal: 10, paddingBottom: 9, borderBottomWidth: 2, borderBottomColor: active === i ? CI.accent : "transparent", marginRight: 4 }}
          >
            <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, color: active === i ? CI.accentLight : CI.muted }}>{m}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={CI.accent} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          {active === 0 && <ScaleModule scale={orderedScale} />}
          {active === 1 && <InterpretModule scale={orderedScale} />}
          {active === 2 && <CorrelationScatterModule />}
          {active === 3 && <PortfolioModule pairs={pairs} initialPairKey={params.pair ?? null} period={data?.analysis_period ?? null} />}

          {active < 3 && (
            <TouchableOpacity onPress={() => setActive((a) => a + 1)} style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 20 }}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: CI.accentLight }}>Siguiente módulo</Text>
              <Ionicons name="arrow-forward" size={14} color={CI.accentLight} />
            </TouchableOpacity>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
