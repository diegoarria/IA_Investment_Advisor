"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — the 6-sector browse
// grid. Same RADAR_CHIP_SECTORS list the chip row already used (no sectors
// invented), counts are the REAL number of published tickers in that
// sector from the already-fetched radarDirectory snapshot (independent of
// quality/valuation — "cuántas empresas publicadas hay", not "cuántas
// califican"). Clicking a card activates that sector chip, same handler
// the old sector-chip row already used.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Zap, Cpu, HeartPulse, Plug, Factory, Layers, type LucideIcon } from "lucide-react";
import type { RadarDirectoryEntry } from "@/app/subvaluadas/radarDirectoryChips";

const BRAND_GREEN = "var(--brand-green)";

export const RADAR_CHIP_SECTORS: { value: string; labelKey: string }[] = [
  { value: "Energy", labelKey: "energy" },
  { value: "Technology", labelKey: "technology" },
  { value: "Healthcare", labelKey: "healthcare" },
  { value: "Utilities", labelKey: "utilities" },
  { value: "Industrials", labelKey: "industrials" },
  { value: "Materials", labelKey: "materials" },
];

const SECTOR_ICON: Record<string, LucideIcon> = {
  Energy: Zap,
  Technology: Cpu,
  Healthcare: HeartPulse,
  Utilities: Plug,
  Industrials: Factory,
  Materials: Layers,
};

export function RadarIndustryCards({
  entries, activeSector, onSelect,
}: { entries: RadarDirectoryEntry[]; activeSector: string | null; onSelect: (sector: string) => void }) {
  const { t } = useTranslation();
  const countBySector = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const e of entries) {
      if (!e.sector) continue;
      counts[e.sector] = (counts[e.sector] ?? 0) + 1;
    }
    return counts;
  }, [entries]);

  return (
    <div className="mb-10">
      <p className="text-sm font-extrabold mb-3" style={{ color: "var(--text)" }}>{t("subvaluadas.industry.title")}</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {RADAR_CHIP_SECTORS.map((s) => {
          const Icon = SECTOR_ICON[s.value];
          const active = activeSector === s.value;
          const count = countBySector[s.value] ?? 0;
          return (
            <button
              key={s.value}
              onClick={() => onSelect(s.value)}
              className="text-left rounded-2xl border p-4 transition-all hover:-translate-y-0.5"
              style={active
                ? { borderColor: BRAND_GREEN, background: "rgba(22,163,74,0.10)" }
                : { borderColor: "var(--border)", background: "var(--card)" }}
            >
              <Icon className="w-5 h-5 mb-2.5" style={{ color: BRAND_GREEN }} />
              <p className="text-sm font-black" style={{ color: "var(--text)" }}>{t(`subvaluadas.sectors.${s.labelKey}`)}</p>
              <p className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>
                {t("subvaluadas.industry.count", { count })}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
