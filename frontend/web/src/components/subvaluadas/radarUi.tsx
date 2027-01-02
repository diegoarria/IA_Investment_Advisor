"use client";

import { Fragment, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Info } from "lucide-react";
import { parseQualitativeSections, type QualitativeSummaryValue } from "@/lib/radarParagraphFormat";

// Nuvos Radar visual system — web twin of mobile's GlowCard / RingGauge /
// DiagRaisedBlock / DiagEyebrow / DiagIconDot (frontend/mobile/src/
// components/subvaluadas/companyDiagnosticShared.tsx). Diego, 2026-09-27:
// "igualito para web app, sin ninguna diferencia" — same radii, gradients,
// sizes and colors as the mobile redesign.

export const GOLD = "#D4A24C";
export const GOLD_LIGHT = "#F5C76B";

// Nuvos Radar — rediseño visual profundo (2026-12-15, misma imagen de
// referencia que Mobile's design/radarTheme.ts: fondo casi negro con
// tinte verde y #16A34A como acento dominante). Additive only — GOLD
// above is untouched so every screen outside the 7 Radar phases that
// still imports it (CompanyDiagnosticHero, ValuationTabs, etc.) keeps
// its current look. Only the phase files migrated to this new palette
// import RADAR_GREEN instead.
export const RADAR_GREEN = "#16A34A";
export const RADAR_GREEN_LIGHT = "#4ADE80";

// Diagonal gradient from a faint tint of `tint` (or a white sheen) into the
// card color, hairline border, 24px radius, 20px padding.
export function GlowCard({
  children, tint, strong, className = "", style,
}: { children: ReactNode; tint?: string; strong?: boolean; className?: string; style?: CSSProperties }) {
  const from = tint ? `${tint}${strong ? "40" : "1c"}` : "rgba(255,255,255,0.05)";
  return (
    <div
      className={`rounded-3xl overflow-hidden p-5 ${className}`}
      style={{
        background: `linear-gradient(135deg, ${from} 0%, var(--card) 70%)`,
        border: `1px solid ${tint ? `${tint}${strong ? "66" : "33"}` : "var(--border)"}`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

// Circular 0-100 gauge with a two-stop gradient stroke; children render in
// the center (the score + /100).
export function RingGauge({
  score, size = 112, stroke = 10, from = GOLD_LIGHT, to = GOLD, track = "rgba(127,127,127,0.18)", children,
}: { score: number; size?: number; stroke?: number; from?: string; to?: string; track?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score)) / 100;
  const id = `ring-${from}-${to}-${size}`.replace(/[^a-zA-Z0-9-]/g, "");
  return (
    <div className="relative flex flex-col items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="absolute inset-0">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={from} />
            <stop offset="1" stopColor={to} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2} cy={size / 2} r={r}
          stroke={`url(#${id})`} strokeWidth={stroke} fill="none" strokeLinecap="round"
          strokeDasharray={`${c * pct} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="relative flex flex-col items-center">{children}</div>
    </div>
  );
}

// Metric tile inside the diagnostic tabs: faint tint → raised surface.
export function RaisedTile({
  children, tint, className = "", style,
}: { children: ReactNode; tint?: string; className?: string; style?: CSSProperties }) {
  return (
    <div
      className={`rounded-2xl p-3.5 ${className}`}
      style={{
        background: `linear-gradient(135deg, ${tint ? `${tint}1f` : "rgba(255,255,255,0.05)"} 0%, var(--raised) 75%)`,
        border: `1px solid ${tint ? `${tint}33` : "var(--border)"}`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

// Small uppercase section label.
export function Eyebrow({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <p className="text-[11px] font-black uppercase tracking-[0.8px] mb-2.5" style={{ color: color ?? "var(--muted)" }}>
      {children}
    </p>
  );
}

// Icon in a tinted circle.
export function IconDot({ children, color, size = 30 }: { children: ReactNode; color: string; size?: number }) {
  return (
    <div
      className="rounded-full flex items-center justify-center shrink-0"
      style={{ width: size, height: size, background: `${color}24`, color }}
    >
      {children}
    </div>
  );
}

// Icon in a tinted rounded square — card/section header marker.
export function IconSquare({ children, color, size = 38 }: { children: ReactNode; color?: string; size?: number }) {
  return (
    <div
      className="flex items-center justify-center shrink-0"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.32), background: color ? `${color}1f` : "var(--raised)" }}
    >
      {children}
    </div>
  );
}

// Pillar section inside the diagnostic tabs card — flat header (icon in a
// tinted square, 16px title, score + chevron) and body, no nested card.
// Local to Nuvos Radar: the shared ui/ExpandableSection is used by other
// pages and keeps its own look.
export function PillarSection({
  title, icon, iconColor, headline, children,
}: { title: string; icon: ReactNode; iconColor: string; headline?: ReactNode; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div>
      <button onClick={() => setExpanded((e) => !e)} aria-expanded={expanded} className="w-full flex items-center justify-between gap-2.5 pb-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <IconSquare color={iconColor} size={34}>{icon}</IconSquare>
          <span className="text-base font-extrabold tracking-tight truncate" style={{ color: "var(--text)" }}>{title}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {headline}
          {expanded
            ? <ChevronUp className="w-4 h-4" style={{ color: "var(--muted)" }} />
            : <ChevronDown className="w-4 h-4" style={{ color: "var(--muted)" }} />}
        </div>
      </button>
      {expanded && <div className="space-y-3.5">{children}</div>}
    </div>
  );
}

// Tinted gradient sub-card with an icon header (Calidad's blocks).
export function TintSubCard({ icon, title, tint, children }: { icon: ReactNode; title: string; tint: string; children: ReactNode }) {
  return (
    <div className="rounded-[20px] p-4" style={{ background: `linear-gradient(135deg, ${tint}1a, var(--raised) 75%)`, border: `1px solid ${tint}33` }}>
      <div className="flex items-center gap-2.5 mb-3.5">
        <IconSquare color={tint} size={34}>{icon}</IconSquare>
        <p className="flex-1 text-[15px] font-extrabold tracking-tight truncate" style={{ color: "var(--text)" }}>{title}</p>
      </div>
      {children}
    </div>
  );
}

// 2026-11-25 (financialTrends freshness note, shared by EntenderFinanzasPreview
// and ResumenPreview so both say exactly the same thing for the same data).
// `_earningsPeriodAsOf` is an internal backend signal (screener.py's own
// recomputation-skip check) — never trust it blindly here: only a real,
// canonical "YYYY-MM-DD" string that round-trips through Date parsing counts
// as confirmed. `null`, the key being entirely absent (legacy rows), and any
// malformed value are all treated identically as "not verified" — never
// shown as if confirmed.
function parseStrictIsoDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return dt;
}

export function financialTrendsFreshnessLabel(period: string | null | undefined): string {
  if (typeof period === "string") {
    const parsed = parseStrictIsoDate(period);
    // A future-dated "reported" period is a contradiction — nothing can
    // have been reported yet for a quarter that hasn't closed. Treated
    // identically to a malformed/null value: never shown as confirmed.
    if (parsed && parsed.getTime() <= Date.now()) {
      const formatted = parsed.toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
      return `Último periodo de resultados reportado: ${formatted}`;
    }
  }
  return "No se ha podido verificar si estas tendencias incluyen el último periodo de resultados reportado.";
}

/** Small, discreet freshness note — secondary to whatever chart/teaser it
 * accompanies, never a banner/alert. Render only alongside real trends. */
export function FinancialTrendsFreshnessNote({ period, className = "" }: { period: string | null | undefined; className?: string }) {
  return (
    <p className={`text-[12px] ${className}`} style={{ color: "var(--muted)" }}>
      {financialTrendsFreshnessLabel(period)}
    </p>
  );
}

/** Diego, 2026-12-02 — same real label as FinancialTrendsFreshnessNote
 * (financialTrendsFreshnessLabel, unchanged), as a compact pill instead of
 * a full-width paragraph: a small dot (green when a real verified date
 * exists, muted when not — same "never shown as confirmed" honesty
 * FinancialTrendsFreshnessNote already has) + the same text, for cards
 * (the Fase 2 financial snapshot, its Resumen teaser) that want a
 * lower-profile "datos al día X" indicator than a standalone line. */
export function FinancialTrendsFreshnessPill({ period, className = "" }: { period: string | null | undefined; className?: string }) {
  const verified = typeof period === "string" && /^\d{4}-\d{2}-\d{2}$/.test(period) && new Date(period).getTime() <= Date.now();
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${className}`}
      style={{ background: "rgba(127,127,127,0.08)", border: "1px solid var(--border)", color: "var(--muted)" }}
    >
      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: verified ? "#16a34a" : "var(--muted)" }} />
      {financialTrendsFreshnessLabel(period)}
    </span>
  );
}

const SPANISH_MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** Diego, 2026-12-02: "CEO desde 8 de agosto, 2017 ... no número, recuerda
 * FÁCIL DE ENTENDER" — `leadership.ceo.since` across the real, researched
 * content is a genuinely mixed bag (confirmed by inspecting all 63
 * published rows): some are a clean ISO date ("2017-08-30"), some are
 * year-month only ("2019-10"), some are already human-written prose
 * ("Febrero de 2023", "1988 (co-fundador de BlackRock...)"), and a few are
 * honest "no se pudo verificar la fecha exacta" notes. This only
 * reformats the genuinely numeric ISO shapes into readable Spanish —
 * never fabricates a day that wasn't researched (year-month renders
 * without a day), and never touches/truncates real prose or caveats,
 * which are already human-readable as written. */
export function formatLeaderSinceDate(since: string | null | undefined): string | null {
  if (!since) return null;
  const fullDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since);
  if (fullDate) {
    const year = Number(fullDate[1]);
    const month = Number(fullDate[2]);
    const day = Number(fullDate[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day) {
      return `${day} de ${SPANISH_MONTHS[month - 1]}, ${year}`;
    }
    return since;
  }
  const yearMonth = /^(\d{4})-(\d{2})$/.exec(since);
  if (yearMonth) {
    const year = Number(yearMonth[1]);
    const month = Number(yearMonth[2]);
    if (month >= 1 && month <= 12) return `${SPANISH_MONTHS[month - 1]} de ${year}`;
    return since;
  }
  // Already human-written prose ("Febrero de 2023", a caveat, a plain
  // year like "1993") — shown exactly as researched, not rewritten.
  return since;
}

// Alphabet's two publicly-traded share classes, 2026-12-08: GOOGL (Class A,
// one vote/share) and GOOG (Class C, no ordinary voting rights) are the
// SAME issuer with the SAME economic rights except voting, and may quote
// at a different price from one another. Rendered next to the ticker on
// every Radar phase's header, both for GOOGL and GOOG, so no one mistakes
// the two for separate companies or assumes one's quote applies to the
// other. Click/tap toggles — no hover-only affordance, works on mobile web.
// Source for the voting-rights/share-class facts below, verified directly
// against SEC EDGAR's own filing index (2026-12-08 audit, NOT inferred):
// Alphabet Inc. Form 10-K, fiscal year ended 2025-12-31, accession
// 0001652044-26-000018, filed with the SEC on 2026-02-05.
// https://www.sec.gov/Archives/edgar/data/1652044/000165204426000018/goog-20251231.htm
// `filedOn` is that real filing date — never confused with `verifiedOn`
// (this feature's own last internal cross-check date), per Diego's
// 2026-12-08 correction: "no presentes diciembre de 2026 como fecha de
// presentación si el documento fue presentado anteriormente."
const SEC_10K_FY2025 = {
  docLabel: "Alphabet Inc. — Formulario 10-K, ejercicio fiscal 2025",
  filedOn: "5 de febrero de 2026",
  url: "https://www.sec.gov/Archives/edgar/data/1652044/000165204426000018/goog-20251231.htm",
  verifiedOn: "8 de diciembre de 2026",
};

const SHARE_CLASS_INFO: Record<string, { label: string; body: string }> = {
  GOOGL: {
    label: "Alphabet Clase A — GOOGL",
    body:
      "Acción Clase A de Alphabet Inc., con un voto por acción en decisiones corporativas. " +
      "Sus derechos económicos (participación en utilidades, dividendos si los hubiera) son los " +
      "mismos que los de la Clase C (GOOG), salvo por el voto. La cotización de GOOGL puede " +
      "diferir de la de GOOG — son instrumentos distintos del mismo emisor, no sustitutos entre sí.",
  },
  GOOG: {
    label: "Alphabet Clase C — GOOG",
    body:
      "Acción Clase C de Alphabet Inc., sin derecho de voto ordinario en decisiones corporativas " +
      "(salvo que la ley lo exija en casos específicos). Sus derechos económicos (participación en " +
      "utilidades, dividendos si los hubiera) son los mismos que los de la Clase A (GOOGL), salvo " +
      "por el voto. La cotización de GOOG puede diferir de la de GOOGL — son instrumentos " +
      "distintos del mismo emisor, no sustitutos entre sí.",
  },
};

// ── Gráficas (rediseño visual profundo, 2026-12-15) ─────────────────
// Web twin of Mobile's design/RadarPrimitives.tsx donut/flow additions
// (react-native-svg there, plain inline <svg> here — Web has no
// charting library). Never normalizes or invents a value: if the real
// segments don't sum to 100%, the remainder of the circle is simply
// left empty rather than forced to complete the shape.

/** Donut/ring multi-segment chart — each segment is a real arc
 * proportional to its own value (0-100), never renormalized against
 * the other segments' sum. */
export function DonutChart({
  segments, size = 120, strokeWidth = 16,
}: { segments: { value: number; color: string }[]; size?: number; strokeWidth?: number }) {
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  let cumulative = 0;
  return (
    <svg width={size} height={size} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--border)" strokeWidth={strokeWidth} fill="none" />
      {segments.map((seg, i) => {
        const pct = Math.max(0, Math.min(100, seg.value)) / 100;
        if (pct <= 0) return null;
        const dash = Math.max(0, c * pct - 1.5); // tiny gap between segments
        const el = (
          <circle
            key={i}
            cx={size / 2} cy={size / 2} r={r}
            stroke={seg.color} strokeWidth={strokeWidth} fill="none"
            strokeDasharray={`${dash} ${c - dash}`}
            strokeDashoffset={-c * cumulative}
            strokeLinecap="round"
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        );
        cumulative += pct;
        return el;
      })}
    </svg>
  );
}

/** Donut legend — label + swatch + real value, never recomputed from
 * the arc (same data source as the chart itself). */
export function DonutLegend({ rows }: { rows: { label: string; value: number; color: string }[] }) {
  return (
    <div className="space-y-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2 min-w-0">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: row.color }} />
          <span className="text-[12.5px] truncate flex-1" style={{ color: "var(--sub)" }}>{row.label}</span>
          <span className="text-[12.5px] font-bold shrink-0" style={{ color: "var(--text)" }}>{row.value.toFixed(0)}%</span>
        </div>
      ))}
    </div>
  );
}

/** Vertical flow of connected steps — generalizes the ad-hoc
 * "Personas usan → Empresas anuncian → Google cobra" pattern each
 * phase file used to reimplement on its own. */
export function FlowSteps({ steps, accent = RADAR_GREEN }: { steps: { label?: string; text: string }[]; accent?: string }) {
  return (
    <div className="flex flex-col gap-1.5 mt-1">
      {steps.map((step, i) => (
        <Fragment key={i}>
          <div className="rounded-2xl px-3.5 py-2.5" style={{ background: `${accent}1a`, border: `1px solid ${accent}4d` }}>
            {step.label && (
              <p className="text-[10.5px] font-black uppercase tracking-wide mb-0.5" style={{ color: "var(--sub)" }}>{step.label}</p>
            )}
            <p className="text-[13.5px] font-bold leading-5" style={{ color: "var(--text)" }}>{step.text}</p>
          </div>
          {i < steps.length - 1 && <div className="text-center text-[15px]" style={{ color: "var(--sub)" }}>↓</div>}
        </Fragment>
      ))}
    </div>
  );
}

/** Diego, 2026-12-15: a long real explanation (business summary, moat
 * detail, etc.) rendered as one unbroken block was hard to read past
 * ~5 lines. Splits the SAME real text into paragraphs at real sentence
 * boundaries (never shortens/rewrites it) and renders each as its own
 * `<p>`, with a small gap between — never a single wall of text for a
 * long narrative explanation. `className`/`style` apply to every
 * paragraph.
 *
 * Diego, 2026-12-15 (follow-up — "no quiero taaanto texto... resumir lo
 * más que se pueda"): on top of the paragraph split above, caps what's
 * shown by default to ~`maxTotalChars` (whole paragraphs only, never a
 * mid-sentence cut) with a real "Ver más" toggle for the rest — never an
 * actual summary/rewrite (that would mean inventing a condensed version
 * of real editorial content, which this session's own discipline never
 * does), just hiding the tail of the SAME real text behind one click.
 * Pass `maxTotalChars={null}` to disable truncation entirely for a short
 * field that should never need it. */
// A flattened paragraph, tagged with which section it came from and (only
// for that section's first paragraph) its real subtitle — `heading` is ""
// for every legacy flat-string field (normalized to one headless section
// above) and for every paragraph after a section's first, so existing
// fields render byte-for-byte as before while a real structured section
// gets a visible subtitle once, right above its own paragraphs.
interface _ParagraphBlock { heading: string; paragraph: string }

function _renderParagraphBlocks(blocks: _ParagraphBlock[], className?: string, style?: CSSProperties) {
  return (
    <>
      {blocks.map((b, i) => (
        <Fragment key={i}>
          {b.heading && (
            <p className={className} style={{ color: style?.color, fontWeight: 800, marginBottom: 4, marginTop: i > 0 ? 14 : 0 }}>
              {b.heading}
            </p>
          )}
          <p className={className} style={{ ...style, marginBottom: i < blocks.length - 1 ? 10 : style?.marginBottom }}>
            {b.paragraph}
          </p>
        </Fragment>
      ))}
    </>
  );
}

export function ParagraphText({
  text, className, style, maxCharsPerParagraph = 380, maxTotalChars = 1200,
}: { text: QualitativeSummaryValue; className?: string; style?: CSSProperties; maxCharsPerParagraph?: number; maxTotalChars?: number | null }) {
  const sections = parseQualitativeSections(text, maxCharsPerParagraph);
  const blocks: _ParagraphBlock[] = sections.flatMap((s) =>
    s.paragraphs.map((p, pi) => ({ heading: pi === 0 ? s.heading : "", paragraph: p }))
  );
  const [expanded, setExpanded] = useState(false);

  if (maxTotalChars == null || blocks.length === 0) {
    return _renderParagraphBlocks(blocks, className, style);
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
      {_renderParagraphBlocks(visible, className, style)}
      {truncated && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="text-[13px] font-extrabold"
          style={{ color: RADAR_GREEN }}
        >
          {expanded ? "Ver menos" : "Ver más"}
        </button>
      )}
    </>
  );
}

export function ShareClassInfoBadge({ ticker }: { ticker: string }) {
  const [open, setOpen] = useState(false);
  const info = SHARE_CLASS_INFO[ticker];
  if (!info) return null;
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={`Qué significa ${info.label}`}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center justify-center w-5 h-5 rounded-full"
        style={{ background: "rgba(212,162,76,0.14)", color: GOLD }}
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      {open && (
        <div
          className="absolute left-0 top-7 z-20 w-[290px] rounded-2xl p-3.5 text-[12.5px] leading-snug shadow-lg"
          style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--text)" }}
        >
          <p className="font-bold mb-1.5" style={{ color: GOLD }}>{info.label}</p>
          <p style={{ color: "var(--sub)" }}>{info.body}</p>
          <div className="mt-2.5 pt-2 text-[11px] space-y-0.5" style={{ color: "var(--muted)", borderTop: "1px solid var(--border)" }}>
            <p>
              <a href={SEC_10K_FY2025.url} target="_blank" rel="noopener noreferrer" className="font-bold underline" style={{ color: "var(--sub)" }}>
                {SEC_10K_FY2025.docLabel} ↗
              </a>
            </p>
            <p>Presentado ante la SEC: {SEC_10K_FY2025.filedOn}</p>
            <p>Última verificación interna: {SEC_10K_FY2025.verifiedOn}</p>
          </div>
        </div>
      )}
    </div>
  );
}
