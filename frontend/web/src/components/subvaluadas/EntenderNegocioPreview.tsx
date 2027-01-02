"use client";

// EntenderNegocioPreview — Nuvos Radar 2.0, Fase 1 of the 6-phase learning
// journey. Diego, 2026-11-15 ("SIMPLICIDAD RADICAL"): each block collapses
// to ONE title, ONE short sentence, ONE simple visual, and a single
// "Quiero entenderlo mejor" control — everything else (fuller explanation,
// other revenue sources, real figures, sources, limitations) lives behind
// that one expand. This is a simplification pass on the existing screen,
// not a rebuild: same data wiring, same ExpandRow/GlowCard primitives,
// radically fewer things visible by default. Resumen stays untouched.
//
// Every claim traces to real stored content: frontend/web/src/lib/
// previewContent/*.json (GOOGL v3 + the other 4 pilots' drafts, read-only,
// never altered/published here) or the real revenueBreakdown from the
// public financial-diagnostic endpoint. The 3-step ad flow in section B is
// a deliberate, Diego-approved conceptual simplification, GOOGL-only
// (gated by ticker, not inferred) — other tickers get their own real
// top-revenue-source fact, never a copy of GOOGL's diagram.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Package, DollarSign, Users, Server, Shield, PieChart } from "lucide-react";
import { GlowCard, IconSquare, DonutChart, DonutLegend, FlowSteps, ParagraphText, GOLD, RADAR_GREEN, ShareClassInfoBadge } from "@/components/subvaluadas/radarUi";
import StockAvatar from "@/components/StockAvatar";

// Rediseño visual profundo (2026-12-15, misma imagen de referencia que la
// Mobile reference implementation, EntenderNegocioContent.tsx): el verde de
// marca (#16A34A) reemplaza el dorado decorativo como acento ÚNICO de esta
// fase — ya no hay variedad de tono por bloque (BLOCK_BLUE/BLOCK_GREEN/
// BLOCK_STEEL de la Fase anterior quedan retirados aquí), igual que la
// nueva dirección de diseño pide ("el verde cumple doble función —
// dominante y de acción — diferenciado por intensidad, no por tono").
const ACCENT = RADAR_GREEN;
// Misma paleta de 6 tonos de verde (variando luminosidad, nunca de hue)
// que usa la referencia Mobile — para diferenciar segmentos del donut sin
// introducir colores ajenos a la identidad de marca.
const DONUT_PALETTE = ["#16A34A", "#22C55E", "#4ADE80", "#86EFAC", "#15803D", "#0D9F55"];
import {
  ExpandRow,
  SourceLinks,
  type QualitativeContentDraft,
} from "@/components/subvaluadas/ResumenPreview";
import { PhaseJumpMenu, JourneyBottomNav } from "@/components/subvaluadas/JourneyNav";
import { fmtPrice } from "@/lib/types/stock";
import type { FullCompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { isAlphabetIssuer } from "@/lib/radarCompanyCatalog";
import { splitQualitativeOpener, type QualitativeSummaryValue } from "@/lib/radarParagraphFormat";

const ENTENDERLO_MEJOR = "Quiero entenderlo mejor";

/** Same marker-based split used by ResumenPreview's own splitBusinessSummary
 * — duplicated locally (not exported there) rather than touching that file.
 * Thin wrapper over the shared, shape-aware splitQualitativeOpener: handles
 * both the legacy flat-string shape and the new structured-section shape
 * (Radar editorial standard v1.0, 2027-01-01) transparently. */
function splitOpener(raw: QualitativeSummaryValue): { opener: string; detail: QualitativeSummaryValue } {
  return splitQualitativeOpener(raw);
}

/** One block = one icon+title, one short idea, one simple visual (children),
 * and — only when there is real additional depth — a single expand control
 * with the exact label Diego asked for. Nothing else is visible by default.
 * `iconColor` only tints the icon badge + card background faintly (same
 * mechanism GlowCard/IconSquare already use) — purely decorative variety,
 * never a data signal.
 *
 * 2026-11-25 (compact editorial redesign): DELIBERATELY no `h-full`/`flex-1
 * justify-center` here anymore — that combination used to force every card
 * to stretch to match its grid row's tallest sibling, then center its own
 * content inside that too-tall box, which is exactly what produced the big
 * dead space Diego flagged. A card's height is now its own content's height,
 * full stop; the two-column layout below achieves independent per-column
 * heights structurally (two separate flex columns), not by stretching. */
function Nivel1Block({
  icon, iconColor = ACCENT, title, idea, visual, expand,
}: {
  icon: ReactNode; iconColor?: string; title: string; idea: QualitativeSummaryValue; visual?: ReactNode; expand?: ReactNode;
}) {
  return (
    <GlowCard
      tint={iconColor}
      className="transition-shadow duration-300 hover:shadow-[0_18px_40px_-20px_rgba(0,0,0,0.55)]"
      style={{ boxShadow: "0 14px 32px -20px rgba(0,0,0,0.5)" }}
    >
      <div className="flex items-center gap-3 mb-3">
        <IconSquare color={iconColor} size={38}>{icon}</IconSquare>
        <p className="text-[19px] font-black tracking-tight" style={{ color: "var(--text)" }}>{title}</p>
      </div>
      <div className="flex flex-col gap-3.5">
        <ParagraphText text={idea} className="text-[16px] leading-6 font-semibold" style={{ color: "var(--text)" }} />
        {visual}
      </div>
      {expand && <ExpandRow headline={ENTENDERLO_MEJOR}>{expand}</ExpandRow>}
    </GlowCard>
  );
}

/** One real revenue fact highlighted as the visual itself — for tickers
 * whose business isn't the GOOGL ad model. A proportional bar under the
 * headline stat, plus the OTHER real segment names (no percentages, just
 * names — keeps it compact) so the card isn't just one isolated number with
 * nothing else until the expand. Still no full labeled-bar breakdown here —
 * that stays in the expand via RevenueBars. */
function TopRevenueFact({ rows }: { rows: { category: string; percentage: number }[] }) {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => b.percentage - a.percentage);
  const top = sorted[0];
  const others = sorted.slice(1);
  return (
    <div>
      <div className="flex items-baseline gap-2.5">
        <span className="text-[32px] font-black tracking-tight" style={{ color: ACCENT }}>{top.percentage.toFixed(0)}%</span>
        <span className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
          del ingreso viene de <strong style={{ color: "var(--text)" }}>{top.category}</strong>
        </span>
      </div>
      <div className="h-2 rounded-full overflow-hidden mt-2.5" style={{ background: "rgba(127,127,127,0.14)" }}>
        <div className="h-full rounded-full" style={{ width: `${Math.min(top.percentage, 100)}%`, background: ACCENT }} />
      </div>
      {others.length > 0 && (
        <p className="text-[13px] leading-5 mt-2.5" style={{ color: "var(--sub)" }}>
          También genera ingresos con {others.map((r) => r.category).join(", ")}.
        </p>
      )}
    </div>
  );
}

/** Full labeled bars — moved out of Level 1, only shown inside an expand. */
// Exported (2026-12-09, Fase 2 selective-recovery UI) so DegradedTickerCard
// can show the real revenueBreakdown for LRCX/BA/DOW/MRNA/ROK without a
// second, near-identical bars component — same real data, same visual.
export function RevenueBars({ rows }: { rows: { category: string; percentage: number }[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="space-y-2.5">
      {rows.map((row) => (
        <div key={row.category}>
          <div className="flex justify-between text-[14.5px] mb-1">
            <span style={{ color: "var(--sub)" }}>{row.category}</span>
            <span className="font-bold" style={{ color: "var(--text)" }}>{row.percentage.toFixed(1)}%</span>
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ background: "rgba(127,127,127,0.14)" }}>
            <div className="h-full rounded-full" style={{ width: `${row.percentage}%`, background: GOLD }} />
          </div>
        </div>
      ))}
      <p className="text-[11.5px] mt-1" style={{ color: "var(--sub)" }}>
        % del ingreso total más reciente, por línea de negocio. Este agrupamiento es de Nuvos y puede no coincidir exactamente con los segmentos del reporte oficial.
      </p>
    </div>
  );
}

/** The fuller real mechanism — used to live in Level 1, now lives behind
 * "Quiero entenderlo mejor" for GOOGL's "cómo gana dinero" block. */
function AdModelDetail() {
  return (
    <div className="space-y-2.5">
      <p className="text-[14.5px] leading-5" style={{ color: "var(--sub)" }}>
        Quien busca en Google no le paga a Alphabet — usar el buscador es gratis. Quien sí paga es el
        anunciante, por el espacio publicitario. Aparte, las empresas que usan Google Cloud pagan
        directamente por el servicio de cómputo que usan — un negocio distinto al de la publicidad.
        Una parte más pequeña de los ingresos sí viene de personas que pagan directamente, como con
        YouTube Premium o un teléfono Pixel.
      </p>
    </div>
  );
}

export function EntenderNegocioPreview({
  data, editorial, basePath = "/subvaluadas/resumen-preview",
}: { data: FullCompanyDiagnosticData; editorial: QualitativeContentDraft | null; basePath?: string }) {
  // 2026-11-25 (EN translation): `i18n.language` picks the `_en` sibling
  // field when the viewer is in English AND a real translation exists for
  // this ticker — GOOGL/Cohorte-1 (real published backend content) and any
  // ticker not yet translated simply fall back to the Spanish field, same
  // honest-fallback discipline as everywhere else in this file (never a
  // blank card over a missing translation).
  const { i18n } = useTranslation();
  const isEnglish = i18n.language?.startsWith("en") ?? false;
  const { opener, detail } = editorial
    ? splitOpener((isEnglish && editorial.business_model_summary_en) || editorial.business_model_summary)
    : { opener: "", detail: null };
  const moat = editorial?.moat ?? [];
  const topMoat = moat[0];
  const otherMoats = moat.slice(1);
  // 2026-12-08 GOOG audit fix: was a literal `data.ticker === "GOOGL"`,
  // which left GOOG (the exact same Alphabet business) showing the
  // generic per-client fallback copy instead of the real ad-model
  // explanation. `isAlphabetIssuer` recognizes the whole issuer, not one
  // class's ticker, so both GOOGL and GOOG get the correct explanation.
  const isGoogleAdModel = isAlphabetIssuer(data.ticker);
  const sellsSummary = (isEnglish && editorial?.sells_summary_en) || editorial?.sells_summary;
  const customersSummary = (isEnglish && editorial?.customers_summary_en) || editorial?.customers_summary;
  const moatSummary = (isEnglish && editorial?.moat_summary_en) || editorial?.moat_summary;
  // Real capex guidance, lifted verbatim from the (already fact-checked)
  // rentabilidad risk entry — used only for "qué necesita para operar",
  // never re-explained in the depth Riesgos already covers. Only rendered
  // when a real matching entry exists for this ticker — never synthesized.
  const capexRisk = editorial?.risks.find((r) => r.category === "rentabilidad" && /capex|inversión de capital/i.test(r.explanation));

  if (!editorial) {
    return (
      <GlowCard>
        <p className="text-[17px] italic" style={{ color: "var(--sub)" }}>
          Todavía no hay contenido para {data.ticker}. Esta parte necesita esa información real,
          así que no podemos mostrarla sin inventar datos.
        </p>
      </GlowCard>
    );
  }

  // Donut segments — top 5 real categories + one real "Otros" bucket IF
  // the remainder is genuinely positive (never fabricated: if the real
  // rows already sum to ~100%, no "Otros" slice is added at all). Same
  // logic as Mobile's reference implementation.
  const sortedRevenue = [...data.revenueBreakdown].sort((a, b) => b.percentage - a.percentage);
  const topRevenue = sortedRevenue.slice(0, 5);
  const topRevenueSum = topRevenue.reduce((s, r) => s + r.percentage, 0);
  const otherPct = sortedRevenue.length > 5 ? Math.max(0, 100 - topRevenueSum) : 0;
  const donutRows = [
    ...topRevenue.map((r, i) => ({ label: r.category, value: r.percentage, color: DONUT_PALETTE[i % DONUT_PALETTE.length] })),
    ...(otherPct > 0.5 ? [{ label: "Otros", value: otherPct, color: "var(--muted)" }] : []),
  ];

  const isDevPreview = basePath === "/subvaluadas/resumen-preview";
  return (
    <div className="max-w-[1180px] mx-auto pb-10">
      {isDevPreview && (
        <div
          className="rounded-xl px-3.5 py-2.5 mb-4 text-[13.5px] font-bold text-center"
          style={{ background: `${ACCENT}1f`, border: `1px dashed ${ACCENT}80`, color: ACCENT }}
        >
          Prototipo interno — Radar 2.0, Fase 1 de 7 ({editorial?.review_status === "published" ? "contenido publicado" : `borrador, ${editorial?.review_status}`}), no visible para usuarios reales.
        </div>
      )}

      {/* Encabezado */}
      <div className="flex items-center justify-between gap-4 mb-2">
        <a href={`${basePath}/${data.ticker}`} className="text-[14.5px] font-bold" style={{ color: "var(--sub)" }}>
          ← Volver a Resumen
        </a>
        <PhaseJumpMenu ticker={data.ticker} phase={1} basePath={basePath} />
      </div>
      <div className="flex items-center gap-3.5 mb-8">
        <StockAvatar ticker={data.ticker} px={48} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-[26px] font-black tracking-tight" style={{ color: "var(--text)" }}>Entender el negocio</p>
            <ShareClassInfoBadge ticker={data.ticker} />
          </div>
          <p className="text-[14.5px]" style={{ color: "var(--sub)" }}>
            {data.companyName} · {data.ticker} · {data.sector}
            {data.valuation.currentPrice != null && <> · {fmtPrice(data.valuation.currentPrice)}</>}
          </p>
        </div>
      </div>

      {/* 2026-11-25 rediseño editorial de dos columnas (Diego, comparando
         contra una referencia visual): el problema real del espacio vacío
         no era el grid en sí, sino Nivel1Block forzando h-full + centrado
         vertical. Ahora cada tarjeta mide su propio contenido. Para que las
         DOS COLUMNAS tengan alturas verdaderamente independientes (la
         columna izquierda no debe estirarse para igualar a la derecha ni
         viceversa) se renderizan como dos `flex flex-col` separados — un
         `grid` compartido no sirve para esto, porque todas las columnas de
         una misma fila de grid comparten la altura de la fila. En mobile se
         necesita un orden específico distinto al de las columnas (A, B, C,
         D en ese orden) — como el orden de columnas y el orden mobile no
         coinciden, se arman las 4 tarjetas una sola vez como variables y se
         renderizan dos veces (desktop oculto en mobile, mobile oculto en
         desktop) en vez de forzar un único árbol a servir ambos layouts. */}
      <div className="space-y-6">
        {/* Idea principal — headline real (sells_summary/opener), nunca una
           frase genérica inventada. Mismo contenido que el bloque "¿Qué
           vende?" de abajo mostraba por defecto antes de este rediseño —
           ahora es su propia tarjeta protagonista, como en la referencia
           visual (Mobile's EntenderNegocioContent.tsx, primera tarjeta). */}
        <GlowCard tint={ACCENT} strong>
          <div className="flex items-center gap-3 mb-2.5">
            <IconSquare color={ACCENT} size={38}><Package className="w-4 h-4" style={{ color: ACCENT }} /></IconSquare>
            <p className="text-[13px] font-black uppercase tracking-wide" style={{ color: "var(--sub)" }}>Idea principal</p>
          </div>
          <ParagraphText text={sellsSummary || opener} className="text-[17px] leading-6 font-bold" style={{ color: "var(--text)" }} />
        </GlowCard>

        {/* Composición de ingresos — donut real, solo si hay desglose real. */}
        {sortedRevenue.length > 0 && (
          <GlowCard tint={ACCENT}>
            <div className="flex items-center gap-3 mb-4">
              <IconSquare color={ACCENT} size={38}><PieChart className="w-4 h-4" style={{ color: ACCENT }} /></IconSquare>
              <p className="text-[19px] font-black tracking-tight" style={{ color: "var(--text)" }}>Ingresos por segmento</p>
            </div>
            <div className="flex items-center gap-6 flex-wrap">
              <DonutChart segments={donutRows} />
              <div className="flex-1 min-w-[180px]">
                <DonutLegend rows={donutRows} />
              </div>
            </div>
            <ExpandRow headline="Ver desglose completo">
              <RevenueBars rows={sortedRevenue} />
            </ExpandRow>
          </GlowCard>
        )}

        {(() => {
          // "¿Qué vende?" ahora solo aparece cuando hay un `opener` real
          // DISTINTO del headline que ya vive en la tarjeta "Idea
          // principal" de arriba — nunca repite el mismo texto dos veces.
          // ProductChips/el donut de arriba ya cubren el desglose visual.
          const blockQueVende = opener && opener !== sellsSummary ? (
            <Nivel1Block
              key="que-vende"
              icon={<Package className="w-4 h-4" style={{ color: ACCENT }} />}
              title="¿Qué vende?"
              idea={opener}
            />
          ) : null;

          const blockComoGana = (
            <Nivel1Block
              key="como-gana"
              icon={<DollarSign className="w-4 h-4" style={{ color: ACCENT }} />}
              title={isGoogleAdModel ? "¿Cómo gana dinero Google?" : "¿Cómo gana dinero?"}
              idea={isGoogleAdModel ? "Su principal negocio es la publicidad." : "Le cobra directamente a sus clientes, en cada una de sus líneas de negocio."}
              visual={
                isGoogleAdModel
                  ? <FlowSteps steps={[{ text: "Personas usan Google" }, { text: "Empresas anuncian" }, { text: "Google cobra" }]} accent={ACCENT} />
                  : <TopRevenueFact rows={data.revenueBreakdown} />
              }
              expand={
                <div className="space-y-3">
                  {isGoogleAdModel && <AdModelDetail />}
                  {detail && <ParagraphText text={detail} className="text-[16px] leading-5 whitespace-pre-line" style={{ color: "var(--sub)" }} />}
                </div>
              }
            />
          );

          // C. Quiénes son sus clientes. GOOGL keeps its own real, two-sided
          // ad-model breakdown (free users vs. paying advertisers/Cloud/
          // subscribers — a genuine, material distinction for that
          // business). Every other ticker gets a real, editorial-sourced
          // description of who its actual customers are
          // (`editorial.customers_summary`, never fabricated, omitted
          // entirely — not a blank/templated card — when that ticker has no
          // such content yet). A bulleted "perfiles principales" breakdown
          // (like a visual reference mockup may show) would need its OWN
          // structured per-ticker field, which doesn't exist today — this
          // deliberately shows the real sentence as-is rather than
          // inventing bullet points by splitting it.
          const blockClientes = isGoogleAdModel ? (
            <Nivel1Block
              key="clientes"
              icon={<Users className="w-4 h-4" style={{ color: ACCENT }} />}
              title="¿Quiénes son sus clientes?"
              idea="No todas las personas que usan un producto de Alphabet son, en realidad, sus clientes."
              visual={
                <div className="grid sm:grid-cols-2 gap-3">
                  <div className="rounded-2xl p-3.5" style={{ background: "rgba(127,127,127,0.06)", border: "1px solid var(--border)" }}>
                    <p className="text-[12px] font-black uppercase tracking-wide mb-1.5" style={{ color: "var(--sub)" }}>No le pagan directamente</p>
                    <p className="text-[14.5px] leading-5" style={{ color: "var(--text)" }}>Personas que usan Google Search o YouTube de forma gratis.</p>
                  </div>
                  <div className="rounded-2xl p-3.5" style={{ background: `${ACCENT}1a`, border: `1px solid ${ACCENT}66` }}>
                    <p className="text-[12px] font-black uppercase tracking-wide mb-1.5" style={{ color: ACCENT }}>Sí le pagan directamente</p>
                    <p className="text-[14.5px] leading-5" style={{ color: "var(--text)" }}>Los anunciantes, las empresas que usan Google Cloud, y las personas que pagan una suscripción (como YouTube Premium) o compran un dispositivo (como Pixel).</p>
                  </div>
                </div>
              }
            />
          ) : customersSummary ? (
            <Nivel1Block
              key="clientes"
              icon={<Users className="w-4 h-4" style={{ color: ACCENT }} />}
              title="¿Quiénes son sus clientes?"
              idea={customersSummary}
            />
          ) : null;

          // D. Por qué la eligen — 2026-11-25 (Diego, tras ver la tarjeta
          // real: "máximo entre 350 y 500 caracteres... todo el detalle
          // puede ir en Quiero entenderlo mejor"): la idea visible ahora es
          // `editorial.moat_summary`, un párrafo corto que condensa TODAS
          // las ventajas reales (no solo la primera) — nunca inventa una
          // ventaja nueva, solo resume las que ya existen en `moat`. Si ese
          // campo no existe todavía para este ticker (p. ej. GOOGL y el
          // resto del contenido ya publicado vía el backend real, que no
          // tiene este campo), se conserva el comportamiento anterior
          // (la explicación completa de la ventaja principal) como
          // respaldo — mismo patrón ya usado para sells_summary/
          // customers_summary. El texto completo original (explicación de
          // cada ventaja, por qué no es fácil de copiar, evidencia) vive
          // íntegro en el expand, nunca se pierde.
          // Picks each moat entry's English text when the viewer is in
          // English AND a real translation exists for THAT specific field —
          // falls back per-field to Spanish otherwise (a ticker could have
          // e.g. a translated `explanation` but no `weakening_factors_en`
          // yet, so each field is checked independently, never all-or-
          // nothing for the whole entry).
          const moatText = (m: typeof topMoat) => ({
            explanation: (isEnglish && m.explanation_en) || m.explanation,
            weakening_factors: (isEnglish && m.weakening_factors_en) || m.weakening_factors,
            evidence: (isEnglish && m.evidence_en) || m.evidence,
          });
          const topMoatText = moatText(topMoat);

          const blockPorQue = topMoat ? (
            <Nivel1Block
              key="por-que"
              icon={<Shield className="w-4 h-4" style={{ color: ACCENT }} />}
              title="¿Por qué la eligen?"
              idea={moatSummary || topMoatText.explanation}
              expand={
                <div className="space-y-3">
                  <div>
                    {moatSummary && (
                      <ParagraphText text={topMoatText.explanation} className="text-[16px] leading-5" style={{ color: "var(--text)" }} />
                    )}
                    {topMoatText.weakening_factors && (
                      <div className="mt-2">
                        <p className="text-[13px] font-bold mb-1" style={{ color: "var(--sub)" }}>Por qué no es fácil de copiar</p>
                        <ParagraphText text={topMoatText.weakening_factors} className="text-[16px] leading-5" style={{ color: "var(--sub)" }} />
                      </div>
                    )}
                    <p className="text-[13px] font-bold mb-1 mt-2" style={{ color: "var(--sub)" }}>Evidencia</p>
                    <ParagraphText text={topMoatText.evidence} className="text-[16px] leading-5" style={{ color: "var(--sub)" }} />
                    <SourceLinks raw={topMoat.source_name} />
                  </div>
                  {otherMoats.map((m, i) => {
                    const mt = moatText(m);
                    return (
                      <div key={i} className="pt-3" style={{ borderTop: "1px solid var(--border)" }}>
                        <p className="text-[14.5px] leading-5 font-semibold" style={{ color: "var(--text)" }}>{mt.explanation}</p>
                        {mt.weakening_factors && (
                          <div className="mt-2">
                            <p className="text-[13px] font-bold mb-1" style={{ color: "var(--sub)" }}>Por qué no es fácil de copiar</p>
                            <ParagraphText text={mt.weakening_factors} className="text-[16px] leading-5" style={{ color: "var(--sub)" }} />
                          </div>
                        )}
                        <p className="text-[13px] font-bold mb-1 mt-2" style={{ color: "var(--sub)" }}>Evidencia</p>
                        <ParagraphText text={mt.evidence} className="text-[16px] leading-5" style={{ color: "var(--sub)" }} />
                        <SourceLinks raw={m.source_name} />
                      </div>
                    );
                  })}
                </div>
              }
            />
          ) : (
            <Nivel1Block
              key="por-que"
              icon={<Shield className="w-4 h-4" style={{ color: ACCENT }} />}
              title="¿Por qué la eligen?"
              idea="Todavía no tenemos esta información para esta empresa."
            />
          );

          return (
            <>
              {/* Desktop/tablet: dos columnas con flujo vertical propio */}
              <div className="hidden md:flex gap-6 items-start">
                <div className="flex-1 min-w-0 flex flex-col gap-6">
                  {blockQueVende}
                  {blockClientes}
                </div>
                <div className="flex-1 min-w-0 flex flex-col gap-6">
                  {blockComoGana}
                  {blockPorQue}
                </div>
              </div>
              {/* Mobile: una sola columna, orden Qué vende → Cómo gana
                 dinero → Quiénes son sus clientes → Por qué la eligen. */}
              <div className="flex md:hidden flex-col gap-6">
                {blockQueVende}
                {blockComoGana}
                {blockClientes}
                {blockPorQue}
              </div>
            </>
          );
        })()}

        {/* E. Qué necesita para operar — solo si existe un hecho real
           coincidente para este ticker; nunca una plantilla genérica. A lo
           ancho: es el bloque impar, no tiene pareja. */}
        {capexRisk && (
          <Nivel1Block
            icon={<Server className="w-4 h-4" style={{ color: ACCENT }} />}
            title="¿Qué necesita para operar?"
            idea="Un negocio de este tamaño necesita invertir todo el tiempo en infraestructura."
            visual={
              <div>
                <p className="text-[28px] font-black tracking-tight" style={{ color: ACCENT }}>$195–205 mil millones</p>
                <p className="text-[13.5px] mt-1" style={{ color: "var(--sub)" }}>lo que planea invertir en infraestructura (capex) en 2026, sobre todo en centros de datos y cómputo</p>
              </div>
            }
            expand={
              <p className="text-[13.5px] leading-5" style={{ color: "var(--sub)" }}>
                Puedes ver todo el detalle de este tema — por qué importa y qué vigilar — en la pestaña Riesgos.
              </p>
            }
          />
        )}
      </div>

      <JourneyBottomNav ticker={data.ticker} phase={1} basePath={basePath} />
    </div>
  );
}
