// Nuvos Radar Mobile — Conocer a quienes dirigen. Rediseño
// "Institutional Luxury" (2026-12-30, rollout por etapas tras Resumen).
// Reference: frontend/web/src/components/subvaluadas/
// ConocerLiderazgoPreview.tsx (the REAL production component).
//
// Same endpoint/hook as every other phase — GET /api/qualitative-
// content/{ticker}'s `leadership` field, via useRadarEditorialContent
// (no second call). Resumen only ever read ceo.{name,since,photo_url};
// this phase reads the full real shape (capital_allocation, decisions,
// incentive_alignment, watch) — same fetch, more of its data.
//
// Deliberately NOT a literal port of Web's 2-column grid — a vertical,
// touch-friendly adaptation. Every section is independently optional,
// mirroring Web's own JSX gates exactly: no `leadership` at all -> the
// same honest fallback Web shows; missing decisions/ownership/
// compensation -> that element is omitted, never fabricated. This
// phase never scores or rates the CEO, and never infers leadership
// quality from stock performance — only the real, sourced facts Web
// itself shows (a decision + its observed outcome + an explicit
// uncertainty note, never framed as causal).
import React, { useState } from "react";
import { Image, Text, TouchableOpacity, View } from "react-native";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import {
  fmtMoney,
  hasCapexFlow,
  capexGrowthPct,
  buybacksDirection,
  capitalAllocationNote,
  resolveCompensation,
  ownershipTotalShares,
} from "../../lib/radarLiderazgoFormat";
import { LuxCard, LuxSectionLabel, LuxExpandRow, LuxSourceChips, LuxLoadingSkeleton, LuxFlowSteps } from "./luxproto/LuxPrimitives";
import { RadarParagraphText } from "./design/RadarPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_SPACE, type LuxColors } from "./luxproto/luxTheme";

/** Real CEO headshot when one is on file, same graceful-fallback
 * discipline as StockAvatar — a missing/failed photo falls back to
 * plain initials, never a broken image or a fabricated stand-in. */
function CeoPhotoOrInitials({ name, photoUrl, colors }: { name: string; photoUrl?: string | null; colors: LuxColors }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      <Image
        source={{ uri: photoUrl }}
        onError={() => setFailed(true)}
        style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: luxRgba(colors.accent, 0.45) }}
      />
    );
  }
  return (
    <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.accent, 0.2), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.45) }}>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.accent }}>{initials}</Text>
    </View>
  );
}

function CapitalAllocationFlow({ items, colors }: { items: { label: string; value: string; real: boolean }[]; colors: LuxColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ borderRadius: 14, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: luxRgba(colors.accent, 0.1), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.35) }}>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textSub, textTransform: "uppercase", textAlign: "center" }}>Una empresa genera efectivo</Text>
      </View>
      <Text style={{ textAlign: "center", color: colors.textSub, marginVertical: 4 }}>↓</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {items.map((item) => (
          <View
            key={item.label}
            style={{
              flexBasis: "47%", flexGrow: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 8, alignItems: "center",
              backgroundColor: item.real ? luxRgba(colors.accent, 0.1) : colors.surface3,
              borderWidth: 1, borderColor: item.real ? luxRgba(colors.accent, 0.35) : colors.border,
              borderStyle: item.real ? "solid" : "dashed", opacity: item.real ? 1 : 0.65,
            }}
          >
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: item.real ? colors.text : colors.textSub }}>{item.value}</Text>
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 10, color: colors.textSub, textAlign: "center", marginTop: 2 }}>{item.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function ConocerLiderazgoContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const { state, retry } = useRadarEditorialContent(data.ticker);

  if (state.kind === "loading") {
    return <LuxLoadingSkeleton colors={colors} />;
  }

  if (state.kind === "unavailable") {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, flex: 1, marginRight: 10 }}>
          No pudimos cargar el contenido de Liderazgo por ahora.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const leadership = state.leadership;

  // Exact Web gate — this whole phase depends on real, sourced
  // leadership research and cannot be built without inventing it.
  if (!leadership || !leadership.ceo?.name) {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 19, color: colors.textSub, fontStyle: "italic" }}>
          Todavía no tenemos información investigada y verificada sobre el liderazgo de {data.ticker} — esta parte
          necesita esa investigación real, y no podemos inventarla.
        </Text>
      </View>
    );
  }

  const ca = leadership.capital_allocation ?? {};
  const capexFlow = hasCapexFlow(ca);
  const growthPct = capexGrowthPct(ca);
  const direction = buybacksDirection(ca);
  const caNote = capitalAllocationNote(ca);
  const ownership = leadership.incentive_alignment?.direct_ownership ?? null;
  const ownershipShares = ownershipTotalShares(ownership);
  const decision = leadership.decisions?.[0];
  const comp = resolveCompensation(leadership.incentive_alignment ?? {});
  const incentive = leadership.incentive_alignment ?? {};
  const watch = (leadership.watch ?? []).slice(0, 3);

  return (
    <View>
      {/* A. ¿Quién dirige la empresa? */}
      <LuxCard colors={colors} elevated tint={colors.accent}>
        <LuxSectionLabel icon="person-outline" tint={colors.accent} label="¿Quién dirige la empresa?" colors={colors} />
        {!!leadership.ceo.role_explanation && (
          <RadarParagraphText text={leadership.ceo.role_explanation} style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }} />
        )}
        <View style={{ marginTop: 10, flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 14, backgroundColor: luxRgba(colors.accent, 0.1), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.4) }}>
          <CeoPhotoOrInitials name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} colors={colors} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.accent, textTransform: "uppercase", marginBottom: 2 }}>CEO actual</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }} numberOfLines={1}>{leadership.ceo.name}</Text>
            {!!leadership.ceo.since && <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 1 }}>Desde {leadership.ceo.since}</Text>}
          </View>
        </View>
        <LuxExpandRow colors={colors}>
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }}>
            El CEO no toma solo todas las decisiones del día a día, pero sí guía la estrategia general de la
            empresa y le responde directamente a la junta directiva y a los accionistas.
          </Text>
          <LuxSourceChips raw={leadership.ceo.source_name} colors={colors} />
        </LuxExpandRow>
      </LuxCard>

      {/* B. ¿Qué hace con el dinero que gana? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="cash-outline" tint={colors.accent} label="¿Qué hace con el dinero que gana?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {capexFlow
            ? `En el año fiscal ${ca.fiscal_year ?? ""}, reinvirtió en el negocio, recompró acciones y pagó dividendos${ca.debt_direction ? ` — pero su deuda de largo plazo ${ca.debt_direction}, no bajó` : ""}.`
            : ca.sector_note ?? caNote ?? "Esta empresa usa su dinero de una forma distinta a una empresa industrial — mira el detalle."}
        </Text>
        {capexFlow && (
          <CapitalAllocationFlow
            colors={colors}
            items={[
              { label: "Reinvertir en el negocio (capex)", value: fmtMoney(ca.capex), real: true },
              { label: "Recomprar acciones", value: fmtMoney(ca.buybacks), real: true },
              { label: "Pagar dividendos", value: fmtMoney(ca.dividends_paid), real: true },
              { label: "Reducir deuda", value: "No este período", real: false },
            ]}
          />
        )}
        <LuxExpandRow colors={colors}>
          {capexFlow && (
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }}>
              Capex real: {fmtMoney(ca.capex)}{ca.fiscal_year ? ` en ${ca.fiscal_year}` : ""}
              {ca.capex_prior_year != null && growthPct != null ? ` (vs. ${fmtMoney(ca.capex_prior_year)} el año anterior, ${growthPct >= 0 ? "+" : ""}${growthPct.toFixed(0)}%)` : ""}.
              {" "}Recompras: {fmtMoney(ca.buybacks)}
              {ca.buybacks_prior_year != null && direction ? ` (vs. ${fmtMoney(ca.buybacks_prior_year)} el año anterior — ${direction})` : ""}.
              {" "}Dividendos pagados: {fmtMoney(ca.dividends_paid)}
              {ca.dividends_paid_prior_year != null ? ` (vs. ${fmtMoney(ca.dividends_paid_prior_year)})` : ""}
              {ca.dividend_per_share_quarterly ? `. Dividendo trimestral: ${ca.dividend_per_share_quarterly}` : ""}.
            </Text>
          )}
          {(ca.long_term_debt_current != null || ca.acquisition_note) && (
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub, marginTop: 8 }}>
              {ca.long_term_debt_prior != null && ca.long_term_debt_current != null
                ? `Deuda de largo plazo: pasó de ${fmtMoney(ca.long_term_debt_prior)} a ${fmtMoney(ca.long_term_debt_current)} en el mismo año${ca.acquisition_note ? ` — ${ca.acquisition_note}` : "."}`
                : ca.acquisition_note}
            </Text>
          )}
          {!!caNote && (
            <View style={{ marginTop: 8 }}>
              <RadarParagraphText text={caNote} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub }} />
            </View>
          )}
          <LuxSourceChips raw={ca.source_name} colors={colors} />
        </LuxExpandRow>
      </LuxCard>

      {/* C. ¿Sus decisiones han funcionado? — omitido sin una decisión real. */}
      {decision && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="checkmark-done-outline" tint={colors.accent} label="¿Sus decisiones han funcionado?" colors={colors} />
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
            Una decisión importante que tomó la empresa, y lo que pasó después — sin decir que una cosa causó la otra, porque no hay pruebas suficientes de eso.
          </Text>
          <LuxFlowSteps
            colors={colors}
            steps={[
              { label: "Decisión tomada", text: decision.decision },
              { label: "Resultado observado", text: decision.outcome },
              { label: "Lo que todavía no sabemos", text: decision.uncertainty },
            ]}
          />
          <LuxExpandRow colors={colors}>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
              Esto no es una calificación del CEO ni una conclusión final — es solo ver dos hechos reales que
              pasaron en el mismo período, no una prueba de que uno causó el otro.
            </Text>
            <LuxSourceChips raw={decision.source_name} colors={colors} />
          </LuxExpandRow>
        </LuxCard>
      )}

      {/* D. ¿Sus intereses se parecen a los accionistas? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="people-circle-outline" tint={colors.accent} label="¿Sus intereses se parecen a los de los accionistas?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {ownership
            ? "Una parte real de lo que gana depende de qué tan bien le vaya a la acción comparada con empresas similares — pero las acciones que tiene a su nombre son pocas."
            : "Una parte real de lo que gana depende de qué tan bien le vaya a la acción comparada con empresas similares — pero no pudimos confirmar cuántas acciones tiene a su nombre en esta investigación."}
        </Text>
        {ownership && ownershipShares != null && (
          <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: colors.surface3 }}>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textSub, textTransform: "uppercase", marginBottom: 4 }}>Acciones que tiene a su nombre</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 16, color: colors.text }}>~{ownership.ownership_pct_approx}% del total en circulación</Text>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, lineHeight: 16, color: colors.textSub, marginTop: 4 }}>
              {ownershipShares.toLocaleString("en-US")} acciones a su nombre (Form 4, SEC) — esto solo no alcanza para saber si sus intereses están alineados con los accionistas.
            </Text>
          </View>
        )}
        <LuxExpandRow colors={colors}>
          {comp.amount != null && (
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }}>
              Última compensación total confirmada: {fmtMoney(comp.amount)}
              {comp.period ? ` en ${comp.period}` : ""}
              {comp.baseSalary != null ? ` (salario base ${fmtMoney(comp.baseSalary)})` : ""}.
            </Text>
          )}
          {comp.verified === false && !!incentive.compensation_2025_note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.compensation_2025_note} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, fontStyle: "italic", color: colors.textSub }} />
            </View>
          )}
          {!!comp.note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={comp.note} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} />
            </View>
          )}
          {!!incentive.pay_structure_note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.pay_structure_note} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} />
            </View>
          )}
          {!!incentive.psu_award && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.psu_award.description} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} />
            </View>
          )}
          {!!incentive.pay_ratio && (
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 6 }}>
              Cuánto gana el CEO comparado con un empleado típico: {incentive.pay_ratio.ceo_to_median_employee}.
            </Text>
          )}
          <View style={{ marginTop: 6 }}>
            <RadarParagraphText text={(ownership ? ownership.note : incentive.direct_ownership_note) ?? ""} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 17, color: colors.textSub }} />
          </View>
          <LuxSourceChips raw={comp.sourceName ?? undefined} colors={colors} />
          {!!incentive.psu_award && <LuxSourceChips raw={incentive.psu_award.source_name} colors={colors} />}
          {ownership && <LuxSourceChips raw={ownership.source_name} colors={colors} />}
        </LuxExpandRow>
      </LuxCard>

      {/* E. ¿Qué deberíamos vigilar de su liderazgo? — omitido sin lista real. */}
      {watch.length > 0 && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="eye-outline" tint={colors.accent} label="¿Qué deberíamos vigilar de su liderazgo?" colors={colors} />
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginBottom: 8 }}>
            Esto es un resumen para recordar lo que viste arriba — no una calificación del CEO ni una recomendación de inversión.
          </Text>
          {watch.map((item, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              <Text style={{ color: colors.accent }}>•</Text>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.text, flex: 1 }}>{item}</Text>
            </View>
          ))}
        </LuxCard>
      )}
    </View>
  );
}
