"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — title + subtitle
// only. The search bar itself stays inline in subvaluadas/page.tsx
// (unchanged, passed in as `children`) so its dropdown's absolute
// positioning relative to its own parent is never disturbed by this
// wrapper.
import { useTranslation } from "react-i18next";

export function RadarHero({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="text-center mb-7">
      <h1 className="text-[26px] sm:text-[32px] font-black tracking-tight leading-tight mb-2.5" style={{ color: "var(--text)" }}>
        {t("subvaluadas.hero.title")}
      </h1>
      <p className="text-sm sm:text-[15px] max-w-xl mx-auto mb-6" style={{ color: "var(--muted)" }}>
        {t("subvaluadas.hero.subtitle")}
      </p>
      {children}
    </div>
  );
}
