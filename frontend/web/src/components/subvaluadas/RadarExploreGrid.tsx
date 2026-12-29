"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — "Empieza a explorar":
// a deterministic slice of REAL published companies from the already-
// fetched radarDirectory snapshot (never random, never fabricated — same
// RadarResultCard used by the sector-browse list, so a null field always
// renders "—" exactly like there). Selection order: tickers with a
// confirmed Score Nuvos first (highest score first, since that's the one
// real "this is worth a look" signal radar-directory carries), then
// alphabetical for the rest, capped at a fixed count — never a random
// shuffle, so the section looks the same on every load/hydration.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { RadarDirectoryEntry } from "@/app/subvaluadas/radarDirectoryChips";
import { RadarResultCard } from "./RadarResultCard";

const EXPLORE_COUNT = 9;

export function RadarExploreGrid({ entries, onOpen }: { entries: RadarDirectoryEntry[]; onOpen: (ticker: string) => void }) {
  const { t } = useTranslation();
  const picks = useMemo(() => {
    const scored = entries.filter((e) => e.score_nuvos !== null).sort((a, b) => (b.score_nuvos as number) - (a.score_nuvos as number));
    const rest = entries.filter((e) => e.score_nuvos === null).sort((a, b) => a.ticker.localeCompare(b.ticker));
    return [...scored, ...rest].slice(0, EXPLORE_COUNT);
  }, [entries]);

  if (picks.length === 0) return null;

  return (
    <div className="mb-10">
      <p className="text-sm font-extrabold mb-3" style={{ color: "var(--text)" }}>{t("subvaluadas.explore.title")}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {picks.map((e) => (
          <RadarResultCard key={e.ticker} entry={e} onClick={() => onOpen(e.ticker)} />
        ))}
      </div>
    </div>
  );
}
