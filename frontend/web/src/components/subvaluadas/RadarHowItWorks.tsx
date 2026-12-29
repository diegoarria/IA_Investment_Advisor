"use client";

// Nuvos Radar landing redesign (Fase 5, 2026-12-29) — static 3-step
// explainer, no data dependency, no network calls.
import { useTranslation } from "react-i18next";
import { Search, LineChart, Lightbulb } from "lucide-react";

const BRAND_GREEN = "var(--brand-green)";
const STEPS = [
  { icon: Search, titleKey: "subvaluadas.howItWorks.discoverTitle", descKey: "subvaluadas.howItWorks.discoverDesc" },
  { icon: LineChart, titleKey: "subvaluadas.howItWorks.analyzeTitle", descKey: "subvaluadas.howItWorks.analyzeDesc" },
  { icon: Lightbulb, titleKey: "subvaluadas.howItWorks.understandTitle", descKey: "subvaluadas.howItWorks.understandDesc" },
];

export function RadarHowItWorks() {
  const { t } = useTranslation();
  return (
    <div className="mb-6">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {STEPS.map((s, i) => (
          <div key={s.titleKey} className="rounded-2xl border p-5" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
            <div className="flex items-center gap-2 mb-3">
              <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "rgba(22,163,74,0.14)" }}>
                <s.icon className="w-4.5 h-4.5" style={{ color: BRAND_GREEN }} />
              </div>
              <span className="text-[11px] font-black tracking-widest" style={{ color: "var(--dim)" }}>{String(i + 1).padStart(2, "0")}</span>
            </div>
            <p className="text-base font-black mb-1" style={{ color: "var(--text)" }}>{t(s.titleKey)}</p>
            <p className="text-[13px] leading-snug" style={{ color: "var(--muted)" }}>{t(s.descKey)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
