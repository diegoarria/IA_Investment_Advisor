"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — the 2 featured
// criterion cards. Counts are real, derived from the already-fetched
// radarDirectory snapshot via the SAME predicates filterRadarDirectoryByChips
// uses internally (isUndervalued/isHighQuality) — never a separately
// invented number. Clicking a card activates that single criterion with NO
// sector selected, which filterRadarDirectoryByChips's Fase 5 extension now
// searches across every sector for.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TrendingDown, Award } from "lucide-react";
import { isHighQuality, isUndervalued, type RadarDirectoryEntry } from "@/app/subvaluadas/radarDirectoryChips";

const BRAND_GREEN = "var(--brand-green)";
const GOLD = "#D4A24C";

export function RadarFeaturedCards({
  entries, onActivate,
}: { entries: RadarDirectoryEntry[]; onActivate: (criterion: "undervalued" | "highQuality") => void }) {
  const { t } = useTranslation();
  const undervaluedCount = useMemo(() => entries.filter(isUndervalued).length, [entries]);
  const highQualityCount = useMemo(() => entries.filter(isHighQuality).length, [entries]);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-10">
      <button
        onClick={() => onActivate("undervalued")}
        className="text-left rounded-2xl border p-5 transition-all hover:-translate-y-0.5"
        style={{ borderColor: "var(--border)", background: "var(--card)" }}
      >
        <div className="w-11 h-11 rounded-xl flex items-center justify-center mb-3" style={{ background: "rgba(22,163,74,0.14)" }}>
          <TrendingDown className="w-5 h-5" style={{ color: BRAND_GREEN }} />
        </div>
        <p className="text-lg font-black mb-1" style={{ color: "var(--text)" }}>{t("subvaluadas.featured.undervaluedTitle")}</p>
        <p className="text-[13px] leading-snug mb-3" style={{ color: "var(--muted)" }}>{t("subvaluadas.featured.undervaluedDesc")}</p>
        <p className="text-sm font-extrabold" style={{ color: BRAND_GREEN }}>
          {t("subvaluadas.featured.count", { count: undervaluedCount })}
        </p>
      </button>

      <button
        onClick={() => onActivate("highQuality")}
        className="text-left rounded-2xl border p-5 transition-all hover:-translate-y-0.5"
        style={{ borderColor: "var(--border)", background: "var(--card)" }}
      >
        <div className="w-11 h-11 rounded-xl flex items-center justify-center mb-3" style={{ background: "rgba(212,162,76,0.14)" }}>
          <Award className="w-5 h-5" style={{ color: GOLD }} />
        </div>
        <p className="text-lg font-black mb-1" style={{ color: "var(--text)" }}>{t("subvaluadas.featured.highQualityTitle")}</p>
        <p className="text-[13px] leading-snug mb-3" style={{ color: "var(--muted)" }}>{t("subvaluadas.featured.highQualityDesc")}</p>
        <p className="text-sm font-extrabold" style={{ color: BRAND_GREEN }}>
          {t("subvaluadas.featured.count", { count: highQualityCount })}
        </p>
      </button>
    </div>
  );
}
