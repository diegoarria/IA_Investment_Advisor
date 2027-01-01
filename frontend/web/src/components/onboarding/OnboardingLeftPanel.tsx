"use client";

// Desktop-only (lg+) editorial panel shown beside the onboarding card —
// added so the wide viewport reads as a real two-column composition
// instead of one narrow card centered in a mostly-empty 1440px canvas.
// Never touches the card's own content/logic; purely additive.
//
// Design: a persistent brand anchor (the approved welcome tagline + the
// same code-drawn market/AI art from step 01, enlarged) stays constant,
// while a one-line "what's happening now" caption reuses each step's own
// already-approved subtitle copy — so every step's panel reads
// differently without inventing new copy that would need its own
// translation pass.

import type { TFunction } from "i18next";
import { Sparkles, Target, Brain, PlayCircle, Link2, Gem, PartyPopper, UserRound } from "lucide-react";
import type { OnboardingStepKey } from "@/lib/onboardingProgress";

const STEP_ICON: Record<OnboardingStepKey, typeof Sparkles> = {
  welcome: Sparkles,
  personal: UserRound,
  goals: Target,
  tools: Brain,
  demo: PlayCircle,
  broker: Link2,
  plan: Gem,
  done: PartyPopper,
};

export default function OnboardingLeftPanel({ step, t }: { step: OnboardingStepKey; t: TFunction }) {
  const Icon = STEP_ICON[step];
  const caption = step === "broker" ? t("onboarding8.broker.subtitle") : t(`onboarding8.${step}.subtitle`);
  // The welcome *card* already shows this exact tagline prominently — repeating
  // it here too would be visually redundant only on that one step.
  const showTagline = step !== "welcome";

  return (
    <div className="animate-fade-in-up">
      <div className="relative h-32 w-full max-w-[360px] mb-8" aria-hidden="true">
        <svg viewBox="0 0 280 80" className="w-full h-full overflow-visible">
          <g opacity="0.85">
            {[
              { x: 20, h: 22, y: 50 }, { x: 42, h: 34, y: 38 }, { x: 64, h: 18, y: 54 },
              { x: 86, h: 44, y: 28 }, { x: 108, h: 30, y: 42 }, { x: 130, h: 52, y: 20 },
            ].map((bar, i) => (
              <rect key={i} x={bar.x} y={bar.y} width="9" height={bar.h} rx="2.5"
                    fill={i % 2 === 0 ? "var(--accent)" : "var(--accent-l)"} opacity={0.35 + i * 0.09} />
            ))}
          </g>
          <line x1="150" y1="40" x2="230" y2="24" stroke="var(--accent-l)" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.5" />
          <line x1="150" y1="40" x2="220" y2="58" stroke="var(--accent-l)" strokeWidth="1.5" strokeDasharray="3 3" opacity="0.5" />
          <circle cx="150" cy="40" r="15" fill="rgba(0,185,109,0.12)" stroke="var(--accent)" strokeWidth="1.5" className="animate-pulse-glow" />
          <circle cx="150" cy="40" r="5" fill="var(--accent-l)" />
          <circle cx="230" cy="24" r="6" fill="var(--card-2)" stroke="var(--border-s)" strokeWidth="1.5" />
          <circle cx="220" cy="58" r="4.5" fill="var(--card-2)" stroke="var(--border-s)" strokeWidth="1.5" />
        </svg>
      </div>

      {showTagline && (
        <h2 className="text-4xl font-black tracking-tight leading-[1.15] mb-4 max-w-[420px]" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
          {t("onboarding8.welcome.title")}<br />
          <span className="gradient-text">{t("onboarding8.welcome.titleAccent")}</span>
        </h2>
      )}

      {showTagline && (
        <div key={step} className="flex items-start gap-3 max-w-[360px] animate-fade-in">
          <div className="w-8 h-8 rounded-xl mt-0.5 shrink-0 flex items-center justify-center" style={{ background: "rgba(0,185,109,0.14)", border: "1px solid rgba(0,185,109,0.25)" }}>
            <Icon className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
          </div>
          <p className="text-sm leading-relaxed mt-1" style={{ color: "var(--muted)" }}>{caption}</p>
        </div>
      )}
    </div>
  );
}
