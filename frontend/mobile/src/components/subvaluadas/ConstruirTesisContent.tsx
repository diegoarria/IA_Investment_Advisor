// Nuvos Radar Mobile — Mi tesis / Tesis de inversión (Fase 8, parity
// audit, 2026-12-09; rediseño visual Fase 12, 2026-12-10). Reference:
// frontend/web/src/components/subvaluadas/ConstruirTesisPreview.tsx
// (the REAL production component).
//
// Real finding from inspecting it line-by-line: this screen is
// ENTIRELY a guided, 6-question wizard that helps the user organize
// their OWN opinion — there is no separate "Nuvos editorial thesis"
// content anywhere in it (unlike every other phase). It also already
// calls `radarThesisApi.get/save` in production (gated by a logged-in
// userId) against migration 127, which is confirmed NOT applied to
// production — meaning Web's own real "save" flow is currently
// hitting a Supabase table that doesn't exist and silently degrading.
//
// Explicit scope decision (Diego, 2026-12-09, after being shown this
// conflict): replicate the wizard's real questions, navigation, and
// dynamic risk/moat-derived options — but NEVER call radarThesisApi,
// NEVER persist answers anywhere (memory across screens, AsyncStorage,
// Supabase). Answers live only in this screen's own component state
// for the current visit; navigating away loses them, and the summary
// step says so honestly instead of offering Web's currently-broken
// save button. This is explicitly NOT "Mi tesis" personal-thesis
// persistence (migration 127/radarThesisApi/history) — that remains a
// future, unauthorized feature per this phase's own restrictions.
//
// Fase 12 only restyles the wizard chrome (progress indicator, card,
// option chips, nav buttons) with the shared design system — the
// exact no-persistence behavior, the 6 real questions, and the
// dynamic risk/moat-derived options are UNCHANGED.
import React, { useState } from "react";
import { Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { fmtPrice } from "../../lib/types/companyDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import {
  EMPTY_ANSWERS,
  Q2_OPTIONS,
  Q6_OPTIONS,
  NO_SE,
  buildRiskOptions,
  buildMoatConcerns,
  buildQ5Options,
  isConcernedAboutCompetition,
  toggleInList,
  q1Label,
  q4Label,
  q6Label,
  listLabel,
  type ThesisAnswers,
} from "../../lib/radarTesisFormat";
import { radarPhasePath } from "../../lib/radarPhaseRoutes";
import { RadarCard, RadarButton, RadarLoadingSkeleton } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, RADAR_RADIUS, RADAR_TYPE, type RadarColors } from "./design/radarTheme";

function OptionChip({ label, selected, onPress, colors }: { label: string; selected: boolean; onPress: () => void; colors: RadarColors }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      style={{
        borderRadius: RADAR_RADIUS.chip, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 8,
        flexDirection: "row", alignItems: "center", gap: 10,
        backgroundColor: selected ? hexToRgba(colors.accent, 0.14) : colors.raised,
        borderWidth: selected ? 1.5 : 1, borderColor: selected ? colors.accent : colors.border,
      }}
    >
      <View style={{
        width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: selected ? colors.accent : colors.border,
        backgroundColor: selected ? colors.accent : "transparent", alignItems: "center", justifyContent: "center",
      }}>
        {selected && <Ionicons name="checkmark" size={12} color="#1A1A1A" />}
      </View>
      <Text style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: "700", color: colors.text, flex: 1 }}>{label}</Text>
    </TouchableOpacity>
  );
}

/** Indicador de progreso del wizard — 6 puntos, el actual en dorado,
 * los completados llenos, los siguientes vacíos. Nunca una barra de
 * carga: aquí "progreso" es cuántas de las 6 preguntas ya respondiste,
 * nada se está cargando. */
function WizardProgress({ step, total, colors }: { step: number; total: number; colors: RadarColors }) {
  return (
    <View style={{ flexDirection: "row", gap: 6, marginHorizontal: 16, marginTop: 10 }}>
      {Array.from({ length: total }).map((_, i) => (
        <View
          key={i}
          style={{
            flex: 1, height: 4, borderRadius: 2,
            backgroundColor: i <= step ? colors.accent : colors.border,
          }}
        />
      ))}
    </View>
  );
}

export function ConstruirTesisContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const { state, retry } = useRadarEditorialContent(data.ticker);

  // In-memory ONLY for this visit — never persisted anywhere, never
  // sent to radarThesisApi. Lost on navigating away, by design.
  const [step, setStep] = useState(0);
  const [a, setA] = useState<ThesisAnswers>(EMPTY_ANSWERS);

  if (state.kind === "loading") {
    return <RadarLoadingSkeleton colors={colors} />;
  }

  if (state.kind === "unavailable") {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 12.5, color: colors.sub, flex: 1, marginRight: 10 }}>
          No pudimos cargar el contenido editorial para construir las opciones de esta fase.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const editorial = state.editorial;
  const risks = editorial?.risks ?? [];
  const moat = editorial?.moat ?? [];
  const riskOptions = buildRiskOptions(risks);
  const moatConcerns = buildMoatConcerns(moat);
  const q5Options = buildQ5Options(riskOptions, moatConcerns);
  const { currentPrice, baseFairValue } = data.valuation ?? {};
  const concernedAboutCompetition = isConcernedAboutCompetition(a.q3, riskOptions);
  const unsureAboutValuation = a.q4 === "no_info";

  const totalQuestions = 6;
  const isSummary = step === totalQuestions;
  const next = () => setStep((s) => Math.min(s + 1, totalQuestions));
  const back = () => setStep((s) => Math.max(s - 1, 0));
  const goTo = (s: number) => setStep(s);

  return (
    <View>
      {!isSummary && (
        <>
          <WizardProgress step={step} total={totalQuestions} colors={colors} />
          <Text style={{ marginHorizontal: 16, marginTop: 8, fontSize: RADAR_TYPE.label, fontWeight: "900", color: colors.sub, textTransform: "uppercase" }}>
            Pregunta {step + 1} de {totalQuestions}
          </Text>
        </>
      )}

      {step === 0 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 10 }}>¿Qué piensas del negocio?</Text>
          <OptionChip label="Me parece un buen negocio" selected={a.q1 === "bueno"} onPress={() => setA({ ...a, q1: "bueno" })} colors={colors} />
          <OptionChip label="Todavía tengo dudas" selected={a.q1 === "dudas"} onPress={() => setA({ ...a, q1: "dudas" })} colors={colors} />
          <OptionChip label="No me convence" selected={a.q1 === "no_convence"} onPress={() => setA({ ...a, q1: "no_convence" })} colors={colors} />
          <OptionChip label="No lo sé todavía" selected={a.q1 === NO_SE} onPress={() => setA({ ...a, q1: NO_SE })} colors={colors} />
        </RadarCard>
      )}

      {step === 1 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 10 }}>¿Qué es lo que más te interesa?</Text>
          {Q2_OPTIONS.map((o) => (
            <OptionChip key={o.key} label={o.label} selected={a.q2.includes(o.key)} onPress={() => setA({ ...a, q2: toggleInList(a.q2, o.key) })} colors={colors} />
          ))}
        </RadarCard>
      )}

      {step === 2 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 6 }}>¿Qué es lo que más te preocupa?</Text>
          <Text style={{ fontSize: RADAR_TYPE.bodySm, color: colors.sub, marginBottom: 10 }}>
            {riskOptions.length > 0 ? "Puedes elegir más de una." : "Todavía no hay riesgos editoriales publicados para esta empresa."}
          </Text>
          {riskOptions.map((o) => (
            <OptionChip key={o.headline} label={o.headline} selected={a.q3.includes(o.headline)} onPress={() => setA({ ...a, q3: toggleInList(a.q3, o.headline) })} colors={colors} />
          ))}
          <OptionChip label="No lo sé / necesito investigar más" selected={a.q3.includes(NO_SE)} onPress={() => setA({ ...a, q3: toggleInList(a.q3, NO_SE) })} colors={colors} />
          {concernedAboutCompetition && (
            <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-industria") as any)} style={{ marginTop: 6 }}>
              <Text style={{ fontSize: 12.5, color: colors.accent, fontWeight: "800" }}>Revisar Industria y competencia →</Text>
            </TouchableOpacity>
          )}
        </RadarCard>
      )}

      {step === 3 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 10 }}>¿Qué opinas del precio frente al valor estimado?</Text>
          <View style={{ padding: 12, borderRadius: 14, backgroundColor: colors.raised, marginBottom: 10 }}>
            <Text style={{ fontSize: 13, color: colors.sub }}>
              Precio actual: <Text style={{ color: colors.text, fontWeight: "800" }}>{currentPrice != null ? fmtPrice(currentPrice) : "no disponible"}</Text>
              {"  ·  "}Valor estimado por Nuvos: <Text style={{ color: colors.text, fontWeight: "800" }}>{baseFairValue != null ? fmtPrice(baseFairValue) : "no disponible"}</Text>
            </Text>
            <Text style={{ fontSize: 11.5, color: colors.muted, marginTop: 4 }}>
              El valor estimado es una estimación de Nuvos sujeta a supuestos, no un hecho — esta es tu propia opinión, no la nuestra.
            </Text>
          </View>
          <OptionChip label="Me parece razonable" selected={a.q4 === "razonable"} onPress={() => setA({ ...a, q4: "razonable" })} colors={colors} />
          <OptionChip label="Me parece elevado" selected={a.q4 === "elevado"} onPress={() => setA({ ...a, q4: "elevado" })} colors={colors} />
          <OptionChip label="No tengo suficiente información" selected={a.q4 === "no_info"} onPress={() => setA({ ...a, q4: "no_info" })} colors={colors} />
          {unsureAboutValuation && (
            <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-valuacion") as any)} style={{ marginTop: 6 }}>
              <Text style={{ fontSize: 12.5, color: colors.accent, fontWeight: "800" }}>Revisar cómo llegamos a este valor →</Text>
            </TouchableOpacity>
          )}
        </RadarCard>
      )}

      {step === 4 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 4 }}>¿Qué podría hacerte cambiar de opinión?</Text>
          <Text style={{ fontSize: RADAR_TYPE.bodySm, color: colors.sub, marginBottom: 10 }}>Elige lo que ya identificamos, o escribe la tuya.</Text>
          {q5Options.map((o) => (
            <OptionChip key={o} label={o} selected={a.q5.includes(o)} onPress={() => setA({ ...a, q5: toggleInList(a.q5, o) })} colors={colors} />
          ))}
          <TextInput
            value={a.q5Own}
            onChangeText={(t) => setA({ ...a, q5Own: t })}
            placeholder="Escribe algo propio (opcional)…"
            placeholderTextColor={colors.muted}
            multiline
            style={{ marginTop: 4, minHeight: 60, borderRadius: 14, padding: 12, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border, color: colors.text, fontSize: 13.5 }}
          />
        </RadarCard>
      )}

      {step === 5 && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 10 }}>¿Cuál es tu horizonte?</Text>
          {Q6_OPTIONS.map((o) => (
            <OptionChip key={o.key} label={o.label} selected={a.q6 === o.key} onPress={() => setA({ ...a, q6: o.key })} colors={colors} />
          ))}
        </RadarCard>
      )}

      {isSummary && (
        <RadarCard colors={colors} tint={colors.accent}>
          <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "900", color: colors.text, marginBottom: 12 }}>Mi tesis sobre {data.companyName}</Text>
          <SummaryRow label="Mi opinión actual" value={q1Label(a.q1)} onEdit={() => goTo(0)} colors={colors} />
          <SummaryRow label="Qué me interesa" value={listLabel(a.q2, Q2_OPTIONS)} onEdit={() => goTo(1)} colors={colors} />
          <SummaryRow label="Qué me preocupa" value={a.q3.filter((v) => v !== NO_SE).join(" · ") || (a.q3.includes(NO_SE) ? "Todavía no lo sé" : "")} onEdit={() => goTo(2)} colors={colors} />
          <SummaryRow label="Qué pienso del precio" value={q4Label(a.q4)} onEdit={() => goTo(3)} colors={colors} />
          <SummaryRow label="Qué podría cambiar mi opinión" value={[...a.q5, a.q5Own].filter(Boolean).join(" · ")} onEdit={() => goTo(4)} colors={colors} />
          <SummaryRow label="Mi horizonte" value={q6Label(a.q6)} onEdit={() => goTo(5)} colors={colors} last />
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.sub, marginTop: 10 }}>
            Esto refleja únicamente lo que elegiste — no es una recomendación de Nuvos ni una evaluación de si tu decisión es buena o mala.
          </Text>
          <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border, flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Ionicons name="information-circle-outline" size={14} color={colors.muted} />
            <Text style={{ fontSize: 11.5, color: colors.sub, flex: 1 }}>
              Tus respuestas se mantienen solo durante esta visita — no se guardan todavía en tu cuenta.
            </Text>
          </View>
        </RadarCard>
      )}

      <View style={{ marginHorizontal: 16, marginTop: 14, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <TouchableOpacity onPress={back} disabled={step === 0} style={{ opacity: step === 0 ? 0.3 : 1, flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Ionicons name="arrow-back" size={15} color={colors.sub} />
          <Text style={{ fontSize: 13.5, fontWeight: "800", color: colors.sub }}>Atrás</Text>
        </TouchableOpacity>
        {!isSummary && (
          <RadarButton label={step === totalQuestions - 1 ? "Ver mi tesis" : "Siguiente"} onPress={next} colors={colors} />
        )}
      </View>

      <View style={{ marginHorizontal: 16, marginTop: 14, flexDirection: "row", alignItems: "center", gap: 6, justifyContent: "center" }}>
        <Ionicons name="alert-circle-outline" size={13} color={colors.muted} />
        <Text style={{ fontSize: 11.5, color: colors.sub, textAlign: "center" }}>
          Esta información es educativa y no constituye una recomendación de compra o venta.
        </Text>
      </View>
    </View>
  );
}

function SummaryRow({ label, value, onEdit, colors, last }: { label: string; value: string; onEdit: () => void; colors: RadarColors; last?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10, paddingBottom: 10, marginBottom: 10, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.border }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: 10.5, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 2 }}>{label}</Text>
        <Text style={{ fontSize: 14, fontWeight: "700", color: colors.text }}>{value || "Sin responder"}</Text>
      </View>
      <TouchableOpacity onPress={onEdit} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
        <Ionicons name="pencil" size={11} color={colors.accent} />
        <Text style={{ fontSize: 12, fontWeight: "900", color: colors.accent }}>Editar</Text>
      </TouchableOpacity>
    </View>
  );
}
