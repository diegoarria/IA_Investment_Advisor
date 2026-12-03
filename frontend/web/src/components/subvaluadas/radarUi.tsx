"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

// Nuvos Radar visual system — web twin of mobile's GlowCard / RingGauge /
// DiagRaisedBlock / DiagEyebrow / DiagIconDot (frontend/mobile/src/
// components/subvaluadas/companyDiagnosticShared.tsx). Diego, 2026-09-27:
// "igualito para web app, sin ninguna diferencia" — same radii, gradients,
// sizes and colors as the mobile redesign.

export const GOLD = "#D4A24C";
export const GOLD_LIGHT = "#F5C76B";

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
