"use client";

// Portafolio → Distribución — rediseño premium (2026-12-09).
// Shared primitives for Posiciones/Sectores/Geografía: one visual
// language (indicator strip, list row, section header) so switching
// between the three never feels like three different screens.
//
// Color: uses the platform's REAL brand green token (--brand-green-l /
// #00e887 dark, #00b96d light) and the REAL dark background (--bg /
// #03060e), not the literal hex values given in the original brief
// (#16a34a is this app's generic "positive/verified" semantic color
// elsewhere — StockDetailModal's "strong buy", a verified-status dot —
// never the brand accent; #020c06 isn't any token already in use). Using
// the app's own established tokens is what actually delivers the
// brief's own "consistencia entre pantallas" requirement.
import type { ReactNode } from "react";
import StockAvatar from "@/components/StockAvatar";

export const ACCENT = "var(--brand-green-l)";

export function fmtMoney(n: number | null | undefined, currency: string, na: string): string {
  if (n === null || n === undefined) return na;
  return `${currency} $${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

export function fmtPct(n: number | null | undefined, na: string, digits = 1): string {
  if (n === null || n === undefined) return na;
  return `${n.toFixed(digits)}%`;
}

// Four-up indicator strip — the "understand in seconds" row at the top of
// every dimension. No card chrome around each one (the brief's "evitar
// exceso de tarjetas"): just number, label, and a hairline separator
// between columns.
export function IndicatorStrip({ items }: { items: { label: string; value: string; sub?: string }[] }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-2xl overflow-hidden mb-5" style={{ background: "var(--border)" }}>
      {items.map((it, i) => (
        <div key={i} className="px-4 py-3.5" style={{ background: "var(--bg)" }}>
          <p className="font-black tracking-tight leading-none" style={{ color: "var(--text)", fontSize: "var(--fs-h1)" }}>{it.value}</p>
          <p className="mt-1 font-semibold" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{it.label}</p>
          {it.sub && <p className="mt-0.5" style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{it.sub}</p>}
        </div>
      ))}
    </div>
  );
}

// A single proportional row: logo, name/ticker, value, %, bar. Shared by
// Posiciones (list mode), Sectores (full list), and Geografía (country
// rows) so all three read as the same visual system end to end.
export function DistributionRow({
  avatarTicker, label, sublabel, pct, value, currency, na, onClick, rightMeta,
}: {
  avatarTicker?: string; label: string; sublabel?: string; pct: number | null; value: number | null;
  currency: string; na: string; onClick?: () => void; rightMeta?: ReactNode;
}) {
  const widthPct = pct !== null ? Math.max(1.5, Math.min(100, pct)) : 0;
  const Wrapper = onClick ? "button" : "div";
  return (
    <Wrapper onClick={onClick} className={`w-full text-left py-2.5 ${onClick ? "hover:opacity-80 transition-opacity" : ""}`}>
      <div className="flex items-center gap-2.5 mb-1.5">
        {avatarTicker && <StockAvatar ticker={avatarTicker} size="sm" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-semibold truncate" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{label}</span>
            <span className="font-bold shrink-0 tabular-nums" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{fmtPct(pct, na)}</span>
          </div>
          {sublabel && <span style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{sublabel}</span>}
        </div>
      </div>
      <div className="flex items-center gap-2.5">
        <div className="flex-1 h-[6px] rounded-full overflow-hidden" style={{ background: "var(--raised)" }}>
          <div className="h-full rounded-full" style={{ width: `${widthPct}%`, background: ACCENT }} />
        </div>
        <span className="shrink-0 tabular-nums" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{fmtMoney(value, currency, na)}</span>
        {rightMeta}
      </div>
    </Wrapper>
  );
}

export function SectionHeading({ icon, title, subtitle }: { icon: ReactNode; title: string; subtitle?: string }) {
  return (
    <div className="mb-4">
      <div className="flex items-center gap-2">
        {icon}
        <h3 className="font-extrabold tracking-tight" style={{ color: "var(--text)", fontSize: "var(--fs-h2)" }}>{title}</h3>
      </div>
      {subtitle && <p className="mt-1" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{subtitle}</p>}
    </div>
  );
}

// View-mode pill switch (List / Treemap, List / Map, etc.) — same control
// everywhere it's needed.
export function ModeSwitch<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { key: T; label: string }[] }) {
  return (
    <div className="inline-flex gap-1 p-0.5 rounded-xl mb-4" style={{ background: "var(--raised)" }}>
      {options.map((o) => (
        <button
          key={o.key}
          onClick={() => onChange(o.key)}
          className="px-3 py-1.5 rounded-lg font-bold transition-colors"
          style={{
            background: value === o.key ? ACCENT : "transparent",
            color: value === o.key ? "#04140c" : "var(--sub)",
            fontSize: "var(--fs-label)",
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
