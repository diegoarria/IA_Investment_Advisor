"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — the single card
// markup used to render one company, extracted from subvaluadas/page.tsx
// so the sector-browse list and the new "Empieza a explorar" grid render
// IDENTICALLY instead of two copies of the same JSX drifting apart. Pure
// presentation: every field it shows comes straight from RadarDirectoryEntry
// (radar_directory_service.py's own payload), never fabricated here — a
// null field renders "—", exactly like before this extraction.
import StockAvatar from "@/components/StockAvatar";
import { useTranslation } from "react-i18next";
import type { RadarDirectoryEntry } from "@/app/subvaluadas/radarDirectoryChips";
import { _SCENARIO_COLOR } from "@/components/subvaluadas/shared";

const GOLD = _SCENARIO_COLOR.base;
const TEAL = _SCENARIO_COLOR.bull;

export function RadarResultCard({ entry, onClick }: { entry: RadarDirectoryEntry; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-4 rounded-2xl border p-4 text-left hover:opacity-90 hover:-translate-y-0.5 transition-all"
      style={{ borderColor: "var(--border)", background: "var(--card)" }}
    >
      <div style={{ width: 44, height: 44 }} className="shrink-0"><StockAvatar ticker={entry.ticker} size="md" /></div>
      <div className="flex-1 min-w-0">
        <p className="text-base font-black tracking-tight" style={{ color: "var(--text)" }}>{entry.ticker}</p>
        <p className="text-[13px] truncate" style={{ color: "var(--muted)" }}>{entry.name}</p>
      </div>
      <div className="flex items-center gap-5 shrink-0">
        <div className="text-right">
          <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.priceLabel")}</p>
          <p className="text-lg font-black tabular-nums" style={{ color: "var(--text)" }}>
            {entry.price !== null ? `$${entry.price.toFixed(2)}` : "—"}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.scoreLabel")}</p>
          <p className="text-lg font-black tabular-nums" style={{ color: entry.score_nuvos !== null ? GOLD : "var(--muted)" }}>
            {entry.score_nuvos !== null ? entry.score_nuvos : "—"}
          </p>
        </div>
        {entry.valuation_verdict === "undervalued" && entry.mos_pct !== null && (
          <span
            className="text-[13px] font-black px-2.5 py-1.5 rounded-xl tabular-nums shrink-0"
            style={{ background: "rgba(45,212,191,0.12)", color: TEAL }}
          >
            +{entry.mos_pct.toFixed(0)}%
          </span>
        )}
      </div>
    </button>
  );
}
