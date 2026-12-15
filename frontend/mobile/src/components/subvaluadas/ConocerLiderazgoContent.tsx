// Nuvos Radar Mobile — Conocer a quienes dirigen (Fase 7, parity
// audit, 2026-12-09; rediseño visual Fase 12, 2026-12-10; rediseño
// visual profundo, 2026-12-15 — imagen de referencia de Diego: fondo
// #020C06, verde #16A34A dominante). Reference: frontend/web/src/
// components/subvaluadas/ConocerLiderazgoPreview.tsx (the REAL
// production component).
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
//
// Visual rediseño (2026-12-15): replaces the old gold/per-section-hue
// scheme (BLOCK_BLUE/BLOCK_GREEN/BLOCK_STEEL) with the new monochrome-
// green accent throughout, and replaces the locally-duplicated 3-step
// flow (DecisionOutcomeSteps) with the shared RadarFlowSteps primitive
// — zero change to what data is fetched, computed or shown.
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
import { RadarCard, RadarSectionHeader, RadarExpandRow, RadarSourceChips, RadarLoadingSkeleton, RadarFlowSteps, RadarParagraphText } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, type RadarColors } from "./design/radarTheme";

/** Real CEO headshot when one is on file, same graceful-fallback
 * discipline as StockAvatar — a missing/failed photo falls back to
 * plain initials, never a broken image or a fabricated stand-in. */
function CeoPhotoOrInitials({ name, photoUrl, colors }: { name: string; photoUrl?: string | null; colors: RadarColors }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      <Image
        source={{ uri: photoUrl }}
        onError={() => setFailed(true)}
        style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.45) }}
      />
    );
  }
  return (
    <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: hexToRgba(colors.accent, 0.2), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.45) }}>
      <Text style={{ fontSize: 14, fontWeight: "900", color: colors.accent }}>{initials}</Text>
    </View>
  );
}

function CapitalAllocationFlow({ items, colors }: { items: { label: string; value: string; real: boolean }[]; colors: RadarColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ borderRadius: 14, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.35) }}>
        <Text style={{ fontSize: 11, fontWeight: "900", color: colors.sub, textTransform: "uppercase", textAlign: "center" }}>Una empresa genera efectivo</Text>
      </View>
      <Text style={{ textAlign: "center", color: colors.sub, marginVertical: 4 }}>↓</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {items.map((item) => (
          <View
            key={item.label}
            style={{
              flexBasis: "47%", flexGrow: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 8, alignItems: "center",
              backgroundColor: item.real ? hexToRgba(colors.accent, 0.1) : colors.raised,
              borderWidth: 1, borderColor: item.real ? hexToRgba(colors.accent, 0.35) : colors.border,
              borderStyle: item.real ? "solid" : "dashed", opacity: item.real ? 1 : 0.65,
            }}
          >
            <Text style={{ fontSize: 13, fontWeight: "900", color: item.real ? colors.text : colors.sub }}>{item.value}</Text>
            <Text style={{ fontSize: 10, fontWeight: "700", color: colors.sub, textAlign: "center", marginTop: 2 }}>{item.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function ConocerLiderazgoContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const { state, retry } = useRadarEditorialContent(data.ticker);

  if (state.kind === "loading") {
    return <RadarLoadingSkeleton colors={colors} />;
  }

  if (state.kind === "unavailable") {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 12.5, color: colors.sub, flex: 1, marginRight: 10 }}>
          No pudimos cargar el contenido de Liderazgo por ahora.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const leadership = state.leadership;

  // Exact Web gate — this whole phase depends on real, sourced
  // leadership research and cannot be built without inventing it.
  if (!leadership || !leadership.ceo?.name) {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontSize: 13.5, lineHeight: 19, color: colors.sub, fontStyle: "italic" }}>
          Todavía no hay contenido investigado y verificado sobre el liderazgo de {data.ticker} — esta fase depende
          de esa investigación real y no puede construirse sin inventar información.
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
      <RadarCard colors={colors} tint={colors.accent} strong>
        <RadarSectionHeader icon="person-outline" tint={colors.accent} label="¿Quién dirige la empresa?" colors={colors} />
        {!!leadership.ceo.role_explanation && (
          <RadarParagraphText text={leadership.ceo.role_explanation} style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }} />
        )}
        <View style={{ marginTop: 10, flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 14, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.4) }}>
          <CeoPhotoOrInitials name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} colors={colors} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: 10, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 2 }}>CEO actual</Text>
            <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text }} numberOfLines={1}>{leadership.ceo.name}</Text>
            {!!leadership.ceo.since && <Text style={{ fontSize: 12, color: colors.sub, marginTop: 1 }}>Desde {leadership.ceo.since}</Text>}
          </View>
        </View>
        <RadarExpandRow colors={colors}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub }}>
            El CEO no toma todas las decisiones operativas por sí solo, pero sí coordina la estrategia general y
            responde directamente ante el consejo de administración y los accionistas.
          </Text>
          <RadarSourceChips raw={leadership.ceo.source_name} colors={colors} />
        </RadarExpandRow>
      </RadarCard>

      {/* B. ¿Qué hace con el dinero que gana? */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="cash-outline" tint={colors.accent} label="¿Qué hace con el dinero que gana?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
          {capexFlow
            ? `En el año fiscal ${ca.fiscal_year ?? ""}, reinvirtió en el negocio, recompró acciones y pagó dividendos${ca.debt_direction ? ` — pero su deuda de largo plazo ${ca.debt_direction}, no bajó` : ""}.`
            : ca.sector_note ?? caNote ?? "Esta empresa asigna su capital de forma distinta a una empresa industrial — ver detalle."}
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
        <RadarExpandRow colors={colors}>
          {capexFlow && (
            <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub }}>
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
            <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub, marginTop: 8 }}>
              {ca.long_term_debt_prior != null && ca.long_term_debt_current != null
                ? `Deuda de largo plazo: pasó de ${fmtMoney(ca.long_term_debt_prior)} a ${fmtMoney(ca.long_term_debt_current)} en el mismo año${ca.acquisition_note ? ` — ${ca.acquisition_note}` : "."}`
                : ca.acquisition_note}
            </Text>
          )}
          {!!caNote && (
            <View style={{ marginTop: 8 }}>
              <RadarParagraphText text={caNote} style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }} />
            </View>
          )}
          <RadarSourceChips raw={ca.source_name} colors={colors} />
        </RadarExpandRow>
      </RadarCard>

      {/* C. ¿Sus decisiones han funcionado? — omitido sin una decisión real. */}
      {decision && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="checkmark-done-outline" tint={colors.accent} label="¿Sus decisiones han funcionado?" colors={colors} />
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
            Una decisión importante de inversión, y lo que se observó después — sin afirmar causalidad que la evidencia no respalda.
          </Text>
          <RadarFlowSteps
            colors={colors}
            steps={[
              { label: "Decisión tomada", text: decision.decision },
              { label: "Resultado observado", text: decision.outcome },
              { label: "Lo que todavía no sabemos", text: decision.uncertainty },
            ]}
          />
          <RadarExpandRow colors={colors}>
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }}>
              Esto no es una calificación del CEO ni una conclusión definitiva — es una observación de dos hechos
              reales ocurridos en el mismo período, no una prueba de que uno causó el otro.
            </Text>
            <RadarSourceChips raw={decision.source_name} colors={colors} />
          </RadarExpandRow>
        </RadarCard>
      )}

      {/* D. ¿Sus intereses se parecen a los accionistas? */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="people-circle-outline" tint={colors.accent} label="¿Sus intereses se parecen a los de los accionistas?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
          {ownership
            ? "Una parte real de su compensación depende de qué tan bien le vaya a la acción frente a sus pares — pero su tenencia directa de acciones es pequeña."
            : "Una parte real de su compensación depende de qué tan bien le vaya a la acción frente a sus pares — su tenencia directa de acciones no pudo confirmarse en esta investigación."}
        </Text>
        {ownership && ownershipShares != null && (
          <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: colors.raised }}>
            <Text style={{ fontSize: 11, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 4 }}>Tenencia directa de acciones</Text>
            <Text style={{ fontSize: 16, fontWeight: "900", color: colors.text }}>~{ownership.ownership_pct_approx}% del total en circulación</Text>
            <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.sub, marginTop: 4 }}>
              {ownershipShares.toLocaleString("en-US")} acciones directas (Form 4, SEC) — no basta por sí sola para concluir alineación.
            </Text>
          </View>
        )}
        <RadarExpandRow colors={colors}>
          {comp.amount != null && (
            <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub }}>
              Última compensación total confirmada: {fmtMoney(comp.amount)}
              {comp.period ? ` en ${comp.period}` : ""}
              {comp.baseSalary != null ? ` (salario base ${fmtMoney(comp.baseSalary)})` : ""}.
            </Text>
          )}
          {comp.verified === false && !!incentive.compensation_2025_note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.compensation_2025_note} style={{ fontSize: 11.5, fontStyle: "italic", color: colors.sub }} />
            </View>
          )}
          {!!comp.note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={comp.note} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
            </View>
          )}
          {!!incentive.pay_structure_note && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.pay_structure_note} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
            </View>
          )}
          {!!incentive.psu_award && (
            <View style={{ marginTop: 6 }}>
              <RadarParagraphText text={incentive.psu_award.description} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
            </View>
          )}
          {!!incentive.pay_ratio && (
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.sub, marginTop: 6 }}>
              Proporción CEO-empleado mediano: {incentive.pay_ratio.ceo_to_median_employee}.
            </Text>
          )}
          <View style={{ marginTop: 6 }}>
            <RadarParagraphText text={(ownership ? ownership.note : incentive.direct_ownership_note) ?? ""} style={{ fontSize: 12, lineHeight: 17, color: colors.sub }} />
          </View>
          <RadarSourceChips raw={comp.sourceName ?? undefined} colors={colors} />
          {!!incentive.psu_award && <RadarSourceChips raw={incentive.psu_award.source_name} colors={colors} />}
          {ownership && <RadarSourceChips raw={ownership.source_name} colors={colors} />}
        </RadarExpandRow>
      </RadarCard>

      {/* E. ¿Qué deberíamos vigilar de su liderazgo? — omitido sin lista real. */}
      {watch.length > 0 && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="eye-outline" tint={colors.accent} label="¿Qué deberíamos vigilar de su liderazgo?" colors={colors} />
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginBottom: 8 }}>
            Esto es un resumen para recordar lo que viste arriba — no una calificación del CEO ni una recomendación de inversión.
          </Text>
          {watch.map((item, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              <Text style={{ color: colors.accent }}>•</Text>
              <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text, flex: 1 }}>{item}</Text>
            </View>
          ))}
        </RadarCard>
      )}
    </View>
  );
}
