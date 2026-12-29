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
      className="w-full flex flex-col gap-3 rounded-2xl border p-4 text-left hover:opacity-90 hover:-translate-y-0.5 transition-all"
      style={{ borderColor: "var(--border)", background: "var(--card)" }}
    >
      <div className="flex items-center gap-3">
        <div style={{ width: 40, height: 40 }} className="shrink-0"><StockAvatar ticker={entry.ticker} size="md" /></div>
        <div className="flex-1 min-w-0">
          <p className="text-base font-black tracking-tight truncate" style={{ color: "var(--text)" }}>{entry.ticker}</p>
          <p className="text-[12px] truncate" style={{ color: "var(--muted)" }}>{entry.name}</p>
        </div>
        {entry.valuation_verdict === "undervalued" && entry.mos_pct !== null && (
          <span
            className="text-[12px] font-black px-2 py-1 rounded-lg tabular-nums shrink-0"
            style={{ background: "rgba(45,212,191,0.12)", color: TEAL }}
          >
            +{entry.mos_pct.toFixed(0)}%
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.priceLabel")}</p>
          <p className="text-base font-black tabular-nums" style={{ color: "var(--text)" }}>
            {entry.price !== null ? `$${entry.price.toFixed(2)}` : "—"}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.scoreLabel")}</p>
          <p className="text-base font-black tabular-nums" style={{ color: entry.score_nuvos !== null ? GOLD : "var(--muted)" }}>
            {entry.score_nuvos !== null ? entry.score_nuvos : "—"}
          </p>
        </div>
      </div>
    </button>
  );
}
