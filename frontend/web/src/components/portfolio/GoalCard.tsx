"use client";

import { Pencil, Target } from "lucide-react";
import type { TFunction } from "i18next";
import { GlowCard, IconSquare, RingGauge, RADAR_GREEN, RADAR_GREEN_LIGHT } from "@/components/subvaluadas/radarUi";

// Rediseño premium de "Meta financiera" (Diego, 2026-12-18). Toda la
// matemática (capital acumulado, restante, % de progreso, tiempo
// estimado) se calcula en portfolio/page.tsx — este componente solo
// presenta esos números ya calculados, nunca los recalcula ni los
// redondea de forma distinta a como se decidió ahí.
//
// `assumedAnnualReturnPct` es SIEMPRE un supuesto para proyectar, nunca
// un resultado histórico garantizado — se etiqueta así explícitamente
// (mismo lenguaje que backend/app/services/etf/total_ownership.py usa
// para su propio "rendimiento hipotético"), corrigiendo el texto previo
// que decía "(histórico)" sobre una tasa que en realidad era asumida.

export default function GoalCard({
  t, goalLabel, goalAmt, accumulated, remaining, progressPct, reached,
  currencySymbol, assumedAnnualReturnPct, timeLabel, onEdit,
}: {
  t: TFunction;
  goalLabel: string;
  goalAmt: number;
  accumulated: number;
  remaining: number;
  progressPct: number;
  reached: boolean;
  currencySymbol: string;
  assumedAnnualReturnPct: number;
  timeLabel: string | null;
  onEdit: () => void;
}) {
  const ringColor = reached ? "#22c55e" : RADAR_GREEN;
  // Un progreso real pero diminuto (ej. 0.3%) no debe desaparecer visualmente
  // como si fuera 0% — el número mostrado (progressPct) nunca cambia, solo
  // se le da un ancho mínimo perceptible a la barra cuando es > 0.
  const barWidthPct = progressPct > 0 ? Math.max(progressPct, 2) : 0;

  return (
    <GlowCard tint={ringColor} className="!p-5">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <IconSquare color={ringColor} size={36}>
            <Target className="w-[18px] h-[18px]" style={{ color: ringColor }} />
          </IconSquare>
          <div className="min-w-0">
            <p className="text-[15px] font-extrabold tracking-tight truncate" style={{ color: "var(--text)" }}>
              {t("portfolio.goal.label")}
            </p>
            <p className="text-[11.5px] leading-tight" style={{ color: "var(--muted)" }}>
              {t("portfolio.goal.description")}
            </p>
          </div>
        </div>
        <button
          onClick={onEdit}
          aria-label={t("portfolio.goal.edit")}
          className="shrink-0 flex items-center justify-center w-8 h-8 rounded-full transition-opacity hover:opacity-80"
          style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--sub)" }}
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 mb-4">
        <RingGauge score={progressPct} size={104} stroke={9} from={RADAR_GREEN_LIGHT} to={ringColor} track="rgba(127,127,127,0.18)">
          <p className="text-[21px] font-black leading-none" style={{ color: reached ? "#22c55e" : "var(--text)" }}>
            {progressPct.toFixed(1)}%
          </p>
          <p className="text-[9.5px] font-bold mt-0.5" style={{ color: "var(--muted)" }}>
            {reached ? t("portfolio.goal.reached") : t("portfolio.goal.completed")}
          </p>
        </RingGauge>

        <div className="flex-1 w-full min-w-0">
          <p className="text-sm font-bold mb-2.5 text-center sm:text-left" style={{ color: "var(--text)" }}>{goalLabel}</p>

          <div className="grid grid-cols-2 gap-2 mb-3">
            <div className="rounded-xl p-2.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
              <p className="text-[9.5px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                {t("portfolio.goal.accumulatedLabel")}
              </p>
              <p className="text-[15px] font-extrabold mt-0.5" style={{ color: "var(--text)" }}>
                {currencySymbol}{accumulated.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </p>
            </div>
            <div className="rounded-xl p-2.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
              <p className="text-[9.5px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                {t("portfolio.goal.remainingLabel")}
              </p>
              <p className="text-[15px] font-extrabold mt-0.5" style={{ color: reached ? "#22c55e" : "var(--text)" }}>
                {reached ? t("portfolio.goal.goalReached") : `${currencySymbol}${remaining.toLocaleString("en-US", { maximumFractionDigits: 0 })}`}
              </p>
            </div>
          </div>

          <div className="h-2.5 rounded-full overflow-hidden mb-1.5" style={{ background: "var(--border)" }}>
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{ width: `${barWidthPct}%`, background: reached ? "#22c55e" : RADAR_GREEN_LIGHT }}
            />
          </div>
          <p className="text-[10.5px]" style={{ color: "var(--dim)" }}>
            {t("portfolio.goal.goalPrefix")} {currencySymbol}{goalAmt.toLocaleString("en-US", { maximumFractionDigits: 0 })}
          </p>
        </div>
      </div>

      {!reached && timeLabel && (
        <div className="pt-3 border-t" style={{ borderColor: "var(--border)" }}>
          <p className="text-[11px]" style={{ color: "var(--sub)" }}>
            {t("portfolio.goal.rateLabel", { rate: `${assumedAnnualReturnPct}%`, time: timeLabel })}
          </p>
          <p className="text-[10px] mt-1" style={{ color: "var(--dim)" }}>
            {t("portfolio.goal.rateDisclaimer")}
          </p>
        </div>
      )}
    </GlowCard>
  );
}
