// Nuvos Radar Mobile — Fase 12 (rediseño visual, 2026-12-10): sistema
// de componentes compartido para las 8 vistas, portando el lenguaje
// visual REAL de Web (radarUi.tsx's GlowCard/IconSquare/RingGauge,
// ResumenPreview.tsx's ExpandRow/SourceLinks pattern) a primitivas
// nativas de React Native. Reemplaza las implementaciones locales
// duplicadas (`colorsFor`/`Card`/`CardTitle`/`ExpandSection`/
// `SourceChips`) que cada archivo de fase tenía por su cuenta desde la
// Fase 2 — mismo contenido/datos, presentación consistente y de mayor
// calidad en las 8 vistas a la vez.
import React, { useRef, useState } from "react";
import { Animated, Easing, Linking, Text, TouchableOpacity, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import Svg, { Circle, Polyline } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { parseSources } from "../../../lib/radarEditorialFormat";
import { parseQualitativeSections, type QualitativeSummaryValue } from "../../../lib/radarParagraphFormat";
import { RADAR_RADIUS, RADAR_TYPE, hexToRgba, type RadarColors } from "./radarTheme";

/** Tarjeta con gradiente tintado — equivalente nativo de Web's
 * GlowCard: gradiente lineal desde el color de tinte (con alpha) hasta
 * `colors.card`, borde del mismo tinte. `strong` sube la intensidad del
 * tinte, igual que en Web. Sustituye el patrón de "borderLeftWidth:3"
 * que las 8 vistas usaban antes — mismo propósito (identidad por
 * sección) con una superficie real, no solo una barra de color. */
export function RadarCard({
  children, tint, strong, colors, style,
}: { children: React.ReactNode; tint?: string; strong?: boolean; colors: RadarColors; style?: object }) {
  const fromAlpha = strong ? 0.22 : 0.1;
  const borderAlpha = strong ? 0.42 : 0.22;
  const from = tint ? hexToRgba(tint, fromAlpha) : hexToRgba("#ffffff", 0.04);
  const borderColor = tint ? hexToRgba(tint, borderAlpha) : colors.border;
  return (
    <LinearGradient
      colors={[from, colors.card]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      locations={[0, 0.7]}
      style={[{ borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor, padding: 18, marginHorizontal: 16, marginTop: 14, overflow: "hidden" }, style]}
    >
      {children}
    </LinearGradient>
  );
}

/** Cuadrado con esquinas redondeadas (squircle) para un ícono tintado —
 * radio = size*0.32, igual que Web's IconSquare. */
export function RadarIconSquare({ children, color, size = 36, colors }: { children: React.ReactNode; color?: string; size?: number; colors: RadarColors }) {
  return (
    <View
      style={{
        width: size, height: size, borderRadius: Math.round(size * 0.32),
        alignItems: "center", justifyContent: "center",
        backgroundColor: color ? hexToRgba(color, 0.14) : colors.raised,
      }}
    >
      {children}
    </View>
  );
}

/** Encabezado de sección: ícono tintado + título — reemplaza el
 * patrón `CardTitle` repetido en las 8 vistas. */
export function RadarSectionHeader({ icon, tint, label, colors }: { icon: keyof typeof Ionicons.glyphMap; tint: string; label: string; colors: RadarColors }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 }}>
      <RadarIconSquare color={tint} colors={colors}>
        <Ionicons name={icon} size={17} color={tint} />
      </RadarIconSquare>
      <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "800", color: colors.text, letterSpacing: -0.2 }}>{label}</Text>
    </View>
  );
}

/** Badge en píldora — para fact_type, verdicts, estados. Nunca implica
 * severidad salvo que el color real ya lo represente (mismo discurso
 * que las 8 vistas ya seguían; esto solo estandariza la presentación). */
export function RadarBadge({ label, color, bg }: { label: string; color: string; bg: string }) {
  return (
    <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: RADAR_RADIUS.pill, backgroundColor: bg, alignSelf: "flex-start" }}>
      <Text style={{ fontSize: 10.5, fontWeight: "800", color }}>{label}</Text>
    </View>
  );
}

/** Botón primario — SIEMPRE el verde de marca (nunca el dorado de
 * Radar), igual que Web reserva el verde para CTAs reales. */
export function RadarButton({ label, onPress, colors, disabled }: { label: string; onPress: () => void; colors: RadarColors; disabled?: boolean }) {
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} activeOpacity={0.85} style={{ opacity: disabled ? 0.5 : 1 }}>
      <LinearGradient
        colors={[colors.accent, colors.accentLight]}
        start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
        style={{ borderRadius: RADAR_RADIUS.chip, paddingHorizontal: 20, paddingVertical: 12, alignItems: "center" }}
      >
        <Text style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: "900", color: "#04140c" }}>{label}</Text>
      </LinearGradient>
    </TouchableOpacity>
  );
}

/** Control de expandir/colapsar estandarizado — mismo rótulo por
 * defecto que Web ("Quiero entenderlo mejor"), configurable para los
 * pocos casos reales donde Web usa otro ("Ver detalle y fuentes"). */
export function RadarExpandRow({ label = "Quiero entenderlo mejor", colors, children }: { label?: string; colors: RadarColors; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
      <TouchableOpacity onPress={() => setOpen((o) => !o)} activeOpacity={0.7} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: "800", color: colors.text }}>{label}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={16} color={colors.muted} />
      </TouchableOpacity>
      {open && <View style={{ marginTop: 12 }}>{children}</View>}
    </View>
  );
}

/** Fuentes como chips cortos, nunca una URL cruda en el cuerpo del
 * texto — mismo parseo (`parseSources`) ya probado desde Fase 3B. */
export function RadarSourceChips({ raw, colors }: { raw: string | undefined; colors: RadarColors }) {
  if (!raw) return null;
  const sources = parseSources(raw);
  if (sources.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
      {sources.map((s, i) => (
        <TouchableOpacity
          key={i} disabled={!s.url} onPress={() => s.url && Linking.openURL(s.url)}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 9, paddingVertical: 4, borderRadius: RADAR_RADIUS.pill, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="document-text-outline" size={10} color={colors.sub} />
          <Text style={{ fontSize: 10.5, fontWeight: "700", color: colors.sub }}>{s.label}</Text>
          {!!s.url && <Ionicons name="open-outline" size={10} color={colors.muted} />}
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Tarjeta de estadística real + delta a/a — reutilizada en Resumen y
 * Finanzas (antes duplicada con estilos ligeramente distintos en cada
 * una). */
export function RadarStatTile({ label, value, delta, deltaKind, colors }: {
  label: string; value: string; delta: number | null; deltaKind: "pct" | "pp"; colors: RadarColors;
}) {
  const flat = delta == null || Math.abs(delta) < 0.05;
  const deltaColor = flat ? colors.muted : delta! > 0 ? colors.up : colors.down;
  return (
    <View style={{ flex: 1, minWidth: 104, borderRadius: RADAR_RADIUS.chip, padding: 12, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ fontSize: RADAR_TYPE.label, fontWeight: "800", color: colors.sub, textTransform: "uppercase" }} numberOfLines={1}>{label}</Text>
      <Text style={{ fontSize: RADAR_TYPE.metric - 4, fontWeight: "900", color: colors.text, marginTop: 3 }} numberOfLines={1}>{value}</Text>
      {delta != null && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginTop: 4 }}>
          <Ionicons name={flat ? "remove" : delta > 0 ? "trending-up" : "trending-down"} size={11} color={deltaColor} />
          <Text style={{ fontSize: 11, fontWeight: "800", color: deltaColor }}>
            {delta > 0 ? "+" : ""}{delta.toFixed(1)}{deltaKind === "pp" ? "pp" : "%"}
          </Text>
        </View>
      )}
    </View>
  );
}

/** Estado vacío/retryable estandarizado — reemplaza el `StateMessage`
 * que vivía dentro de RadarPhaseScreen.tsx con un ícono emoji plano. */
export function RadarEmptyState({
  icon, tint, title, subtitle, colors, onRetry, retryLabel = "Reintentar",
}: { icon: keyof typeof Ionicons.glyphMap; tint?: string; title: string; subtitle: string; colors: RadarColors; onRetry?: () => void; retryLabel?: string }) {
  return (
    <View style={{ alignItems: "center", justifyContent: "center", paddingVertical: 56, paddingHorizontal: 28 }}>
      <RadarIconSquare color={tint ?? colors.muted} size={52} colors={colors}>
        <Ionicons name={icon} size={24} color={tint ?? colors.muted} />
      </RadarIconSquare>
      <Text style={{ fontSize: RADAR_TYPE.h2, fontWeight: "800", color: colors.text, textAlign: "center", marginTop: 16, marginBottom: 6 }}>{title}</Text>
      <Text style={{ fontSize: RADAR_TYPE.bodySm, color: colors.sub, textAlign: "center", lineHeight: 19 }}>{subtitle}</Text>
      {onRetry && <View style={{ marginTop: 18 }}><RadarButton label={retryLabel} onPress={onRetry} colors={colors} /></View>}
    </View>
  );
}

/** Diego, 2026-12-15: a long real explanation (business summary, moat
 * detail, etc.) rendered as one unbroken block was hard to read past
 * ~5 lines. Splits the SAME real text into paragraphs at real sentence
 * boundaries (never shortens/rewrites it) and renders each as its own
 * `Text`, with a small gap between — never a single wall of text for a
 * long narrative explanation. `style` applies to every paragraph.
 *
 * Diego, 2026-12-15 (follow-up — "no quiero taaanto texto... resumir lo
 * más que se pueda"): on top of the paragraph split above, caps what's
 * shown by default to ~`maxTotalChars` (whole paragraphs only, never a
 * mid-sentence cut) with a real "Ver más" toggle for the rest — never an
 * actual summary/rewrite (that would mean inventing a condensed version
 * of real editorial content, which this session's own discipline never
 * does), just hiding the tail of the SAME real text behind one tap. Pass
 * `maxTotalChars={null}` to disable truncation entirely for a short field
 * that should never need it. */
// A flattened paragraph, tagged with its section's real subtitle (only on
// that section's first paragraph) — see Web's radarUi.tsx _ParagraphBlock
// for the identical web-side counterpart. `heading` is "" for every legacy
// flat-string field and for every paragraph after a section's first, so
// existing fields render exactly as before.
interface _ParagraphBlock { heading: string; paragraph: string }

function _renderParagraphBlocks(blocks: _ParagraphBlock[], style?: object) {
  return (
    <>
      {blocks.map((b, i) => (
        <React.Fragment key={i}>
          {!!b.heading && (
            <Text style={[style, { fontWeight: "800" as const, marginBottom: 4, marginTop: i > 0 ? 14 : 0 }]}>
              {b.heading}
            </Text>
          )}
          <Text style={[style, i < blocks.length - 1 ? { marginBottom: 10 } : undefined]}>{b.paragraph}</Text>
        </React.Fragment>
      ))}
    </>
  );
}

export function RadarParagraphText({ text, style, maxCharsPerParagraph = 260, maxTotalChars = 1200 }: {
  text: QualitativeSummaryValue; style?: object; maxCharsPerParagraph?: number; maxTotalChars?: number | null;
}) {
  const sections = parseQualitativeSections(text, maxCharsPerParagraph);
  const blocks: _ParagraphBlock[] = sections.flatMap((s) =>
    s.paragraphs.map((p, pi) => ({ heading: pi === 0 ? s.heading : "", paragraph: p }))
  );
  const [expanded, setExpanded] = useState(false);

  if (maxTotalChars == null || blocks.length === 0) {
    return _renderParagraphBlocks(blocks, style);
  }

  let shownCount = 0;
  let total = 0;
  for (const b of blocks) {
    if (shownCount > 0 && total + b.paragraph.length > maxTotalChars) break;
    total += b.paragraph.length;
    shownCount++;
  }
  const truncated = shownCount < blocks.length;
  const visible = expanded ? blocks : blocks.slice(0, shownCount);

  return (
    <>
      {_renderParagraphBlocks(visible, style)}
      {truncated && (
        <TouchableOpacity onPress={() => setExpanded((e) => !e)} activeOpacity={0.7} style={{ marginTop: 2 }}>
          <Text style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: "800", color: "#16A34A" }}>
            {expanded ? "Ver menos" : "Ver más"}
          </Text>
        </TouchableOpacity>
      )}
    </>
  );
}

/** Bloque "skeleton" simple — un rectángulo con pulso de opacidad
 * (Animated nativo, sin dependencias nuevas) para los estados de carga,
 * en vez de un spinner aislado sin estructura. */
export function RadarSkeletonBlock({ colors, height = 16, width = "100%", radius = 8, style }: {
  colors: RadarColors; height?: number; width?: number | string; radius?: number; style?: object;
}) {
  const pulse = useRef(new Animated.Value(0.4)).current;
  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.4, duration: 650, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return (
    <Animated.View style={[{ height, width, borderRadius: radius, backgroundColor: colors.raised, opacity: pulse }, style]} />
  );
}

// ── Gráficas (rediseño visual profundo, 2026-12-15) ─────────────────
// Antes de este cambio, SOLO Valuación tenía una gráfica SVG real (un
// line chart de 2 series) — el resto de las 7 fases usaba barras hechas
// con <View> de ancho porcentual. Estas primitivas son las piezas
// reales/compartidas que las 7 fases usan ahora — nunca normalizan ni
// inventan un valor: si los segmentos reales no suman 100%, el resto
// del círculo simplemente queda vacío (el dato real nunca se fuerza a
// completar la figura).

/** Dona/anillo multi-segmento — cada segmento es un arco proporcional
 * a su valor REAL (0-100), nunca renormalizado contra la suma de los
 * demás segmentos. Usado para composición de ingresos (Negocio) y
 * cualquier desglose porcentual real. */
export function RadarDonutChart({
  segments, size = 120, strokeWidth = 16, colors,
}: {
  segments: { value: number; color: string }[];
  size?: number; strokeWidth?: number; colors: RadarColors;
}) {
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  let cumulative = 0;
  return (
    <Svg width={size} height={size}>
      <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.border} strokeWidth={strokeWidth} fill="none" />
      {segments.map((seg, i) => {
        const pct = Math.max(0, Math.min(100, seg.value)) / 100;
        if (pct <= 0) return null;
        const dash = Math.max(0, c * pct - 1.5); // tiny gap between segments
        const el = (
          <Circle
            key={i}
            cx={size / 2} cy={size / 2} r={r}
            stroke={seg.color} strokeWidth={strokeWidth} fill="none"
            strokeDasharray={`${dash} ${c - dash}`}
            strokeDashoffset={-c * cumulative}
            strokeLinecap="round"
            rotation={-90} originX={size / 2} originY={size / 2}
          />
        );
        cumulative += pct;
        return el;
      })}
    </Svg>
  );
}

/** Leyenda de la dona — lista de etiqueta + swatch + valor real, nunca
 * recalculada a partir del arco (misma fuente de datos que el chart). */
export function RadarDonutLegend({ rows, colors }: { rows: { label: string; value: number; color: string }[]; colors: RadarColors }) {
  return (
    <View style={{ gap: 7 }}>
      {rows.map((row, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: row.color }} />
          <Text style={{ fontSize: 12, color: colors.sub, flex: 1 }} numberOfLines={1}>{row.label}</Text>
          <Text style={{ fontSize: 12, fontWeight: "800", color: colors.text }}>{row.value.toFixed(0)}%</Text>
        </View>
      ))}
    </View>
  );
}

/** Comparación de barras horizontales — para competidores, participación
 * de mercado, o cualquier ranking real. `highlight` marca la fila que
 * representa a la propia empresa (verde, resto neutral), igual que el
 * MarketShareCard que reemplaza, nunca normalizado a que sume 100. */
export function RadarBarComparison({ rows, colors }: {
  rows: { label: string; value: number; highlight?: boolean }[]; colors: RadarColors;
}) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <View style={{ gap: 10 }}>
      {rows.map((row, i) => (
        <View key={i}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
            <Text numberOfLines={1} style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: row.highlight ? "800" : "600", color: row.highlight ? colors.text : colors.sub, flex: 1, marginRight: 8 }}>{row.label}</Text>
            <Text style={{ fontSize: RADAR_TYPE.bodySm, fontWeight: "800", color: colors.text }}>{row.value.toFixed(0)}%</Text>
          </View>
          <View style={{ height: 7, borderRadius: 4, backgroundColor: colors.raised, overflow: "hidden" }}>
            <View style={{ height: "100%", width: `${Math.min(100, (row.value / max) * 100)}%`, backgroundColor: row.highlight ? colors.accent : colors.muted, borderRadius: 4 }} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Gráfica de líneas simple — reemplaza/generaliza el Polyline que solo
 * existía en Valuación, ahora reutilizable también en Finanzas. Nunca
 * interpola/inventa puntos — grafica exactamente los valores reales
 * recibidos. */
export function RadarLineChart({ series, height = 110, width = 280 }: {
  series: { points: number[]; color: string; dashed?: boolean }[];
  height?: number; width?: number;
}) {
  const all = series.flatMap((s) => s.points).filter((v) => Number.isFinite(v));
  if (all.length < 2) return null;
  const min = Math.min(...all) * 0.94;
  const max = Math.max(...all) * 1.06;
  const span = max - min || 1;
  const toPoints = (pts: number[]) =>
    pts.map((v, i) => `${(i / (pts.length - 1)) * width},${height - ((v - min) / span) * height}`).join(" ");
  return (
    <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      {series.map((s, i) => (
        <Polyline key={i} points={toPoints(s.points)} fill="none" stroke={s.color} strokeWidth={2.5} strokeDasharray={s.dashed ? "5,4" : undefined} />
      ))}
    </Svg>
  );
}

/** Barras verticales agrupadas (hasta 2 series) — para evolución de
 * ingresos/márgenes en Finanzas. Mismo principio: solo años/valores
 * reales, nunca interpolados. */
export function RadarGroupedBars({ categories, series, colors }: {
  categories: string[];
  series: { values: (number | null)[]; color: string }[];
  colors: RadarColors;
}) {
  const allVals = series.flatMap((s) => s.values).filter((v): v is number => v != null);
  const max = Math.max(...allVals, 1);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10, height: 100 }}>
      {categories.map((cat, ci) => (
        <View key={cat} style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, justifyContent: "center", width: "100%", flex: 1 }}>
            {series.map((s, si) => {
              const v = s.values[ci];
              if (v == null) return <View key={si} style={{ width: `${80 / series.length}%` }} />;
              return (
                <View
                  key={si}
                  style={{ width: `${80 / series.length}%`, height: Math.max(4, (v / max) * 82), backgroundColor: s.color, borderRadius: 3 }}
                />
              );
            })}
          </View>
          <Text style={{ fontSize: 10.5, fontWeight: "700", color: colors.sub, marginTop: 4 }}>{cat}</Text>
        </View>
      ))}
    </View>
  );
}

/** Flujo vertical de pasos conectados por una flecha — generaliza el
 * patrón "Cambio → Qué significa → Efecto" / "Decisión → Resultado →
 * Incertidumbre" que Negocio/Industria/Liderazgo reimplementaban cada
 * uno por su cuenta. */
export function RadarFlowSteps({ steps, colors }: { steps: { label?: string; text: string }[]; colors: RadarColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      {steps.map((step, i) => (
        <View key={i}>
          <View style={{ borderRadius: RADAR_RADIUS.chip, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.3) }}>
            {!!step.label && <Text style={{ fontSize: 10.5, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 2 }}>{step.label}</Text>}
            <Text style={{ fontSize: 13, fontWeight: "700", color: colors.text, lineHeight: 18 }}>{step.text}</Text>
          </View>
          {i < steps.length - 1 && <Text style={{ textAlign: "center", color: colors.sub, marginVertical: 2 }}>↓</Text>}
        </View>
      ))}
    </View>
  );
}

/** Badge de impacto — SOLO para campos de impacto/materialidad REALES
 * (nunca inventa un nivel que el dato no traiga). "alto"/"medio"/"bajo"
 * son los 3 valores reales que el backend puede enviar. */
export function RadarImpactBadge({ level, colors }: { level: "alto" | "medio" | "bajo"; colors: RadarColors }) {
  const map = {
    alto: { label: "Alto", color: colors.down, bg: hexToRgba(colors.down, 0.14) },
    medio: { label: "Medio", color: "#F59E0B", bg: "rgba(245,158,11,0.14)" },
    bajo: { label: "Bajo", color: colors.muted, bg: hexToRgba(colors.muted, 0.14) },
  } as const;
  const m = map[level];
  return <RadarBadge label={m.label} color={m.color} bg={m.bg} />;
}

/** Pantalla completa de carga tipo skeleton — header + nav + 2 tarjetas
 * fantasma, en vez de un único spinner centrado sin estructura. Usado
 * mientras `useRadarDiagnostic`/`useRadarEditorialContent` resuelven. */
export function RadarLoadingSkeleton({ colors }: { colors: RadarColors }) {
  return (
    <View style={{ paddingTop: 8 }}>
      <View style={{ marginHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
        <RadarSkeletonBlock colors={colors} height={52} width={52} radius={26} />
        <View style={{ flex: 1, gap: 8 }}>
          <RadarSkeletonBlock colors={colors} height={16} width="70%" />
          <RadarSkeletonBlock colors={colors} height={12} width="45%" />
        </View>
      </View>
      <RadarSkeletonBlock colors={colors} height={110} radius={22} style={{ marginHorizontal: 16, marginTop: 20 }} />
      <RadarSkeletonBlock colors={colors} height={140} radius={22} style={{ marginHorizontal: 16, marginTop: 14 }} />
    </View>
  );
}
