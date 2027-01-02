"use client";

// 8-step onboarding redesign (2027-01), approved by Diego to replace the
// prior 5-sub-step "quick" onboarding at this same route (every signup
// path — email and Google OAuth — already redirects a profile-less user
// here; no route change needed for this piece of the work).
//
// Design constraints from the brief:
//  - Total flow completable in ~60-90s (max 2min) — every step but
//    "personal" (account creation) and "plan" is either visual-only or a
//    single tap, and broker-connect/checkout are both fully skippable.
//  - Resume, never repeat: progress is derived from the profile (see
//    onboardingProgress.ts) — an abandoned onboarding picks up exactly
//    where it left off.
//  - The 30-day Premium trial starts ONLY on step 08's "Comenzar a
//    explorar Nuvos" (POST /profile/complete-onboarding) — never at
//    profile creation (step 02). See backend/app/api/routes/profile.py.
//  - Step 03's objective (learn/improve/deepen) is a separate concept
//    from the pre-registration browsing intent tracked by
//    onboardingAnalytics.ts — never conflated, per Diego's explicit
//    instruction.
//  - All demos use real product visual language with fixed, clearly
//    labeled example data (EcosystemDemo.tsx) — never a live call this
//    early, and never data presented as the user's own.
import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import {
  Upload, PlayCircle, X as XIcon, Brain, Radar as RadarIcon, GraduationCap,
  ListChecks, Sparkles, ChevronLeft, TrendingUp, PieChart as PieChartIcon, LineChart,
  Target, Compass, Link2, ShieldCheck,
} from "lucide-react";
import { profile as profileApi, market as marketApi, billing as billingApi } from "@/lib/api";
import { useProfileStore, useAuthStore, useChatStore, useLanguageStore, useSubscriptionStore } from "@/lib/store";
import { usePortfolioStore } from "@/lib/portfolioStore";
import { readOnboardingGoal, clearOnboardingGoal, checkOnboardingActivation } from "@/lib/onboardingAnalytics";
import {
  type OnboardingStepKey, type OnboardingObjective,
  resumeStep, withStepMarked, withOnboardingObjective,
} from "@/lib/onboardingProgress";
import { demoTabForGoal, destinationForGoal, type DemoTab } from "@/lib/onboardingGoalRouting";
import { loadPersonalDraft, savePersonalDraft, clearPersonalDraft } from "@/lib/onboardingPersonalDraft";
import type { UserProfile } from "@/lib/types";
import BrokerConnectModal from "@/components/BrokerConnectModal";
import EmailImportCard from "@/components/EmailImportCard";
import EmbeddedCheckout from "@/components/EmbeddedCheckout";
import PricingModal from "@/components/PricingModal";
import OnboardingLeftPanel from "@/components/onboarding/OnboardingLeftPanel";
import {
  ArthurDemo, FairValueDemo, PortfolioXRayDemo, EtfLookThroughDemo, AcademyDemo,
} from "@/components/marketing/EcosystemDemo";

const TERMS_VERSION = "2027-01-onboarding8";
const TUTORIAL_VIDEO_URL = "https://www.youtube.com/embed/IMVv5gdsdh4?autoplay=1&rel=0";

// Dots only cover welcome..plan — "done" is a celebratory screen, not a
// step the user tracks progress toward.
const DOT_STEPS: OnboardingStepKey[] = ["welcome", "personal", "goals", "tools", "demo", "broker", "plan"];

type ExtractedPos = { ticker: string; name: string; shares: number | null; avg_price: number };

// Diego, 2027-01-01 (step 02 production incident): a raw, undiagnosable
// "Internal Server Error" from an unguarded backend query reached the
// user verbatim, because this screen trusted ANY string `detail` as
// safe to show. A translated backend message is still a plain string —
// this only filters out the shapes a real backend bug produces (the
// bare platform default, a stack trace, an exception repr), so a
// legitimate future backend message keeps working without a client
// release. Defense in depth: the backend should never send these, but
// the user must never see them even if some future code path slips.
function isSafeUserFacingError(msg: string): boolean {
  const m = msg.toLowerCase();
  if (!m.trim()) return false;
  if (m.length > 300) return false;
  return !(
    m.includes("internal server error") ||
    m.includes("traceback") ||
    m.includes("exception") ||
    m.includes("stack trace") ||
    /\.py["):]/.test(m)
  );
}

export default function OnboardingQuickPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { setProfile } = useProfileStore();
  const { isAuthenticated, authRestoring, userId } = useAuthStore();
  const { language } = useLanguageStore();
  const addPosition = usePortfolioStore((s) => s.addPosition);

  const MONTHS = t("onboarding.months", { returnObjects: true }) as string[];
  const COUNTRIES = t("onboarding.countries", { returnObjects: true }) as Record<string, string>;

  // `null` while we haven't resolved a resume point yet — avoids a flash
  // of "welcome" for a returning user who's actually mid-flow.
  const [profile, setLocalProfile] = useState<UserProfile | null>(null);
  const [step, setStep] = useState<OnboardingStepKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Fase 4 (2027-01-01): distinguishes *why* a save isn't done yet, so the
  // UI can tell "saving", "retrying after a connection blip", "you need
  // to fix something", and "we're out of retries but kept your data
  // locally" apart instead of one undifferentiated spinner/error pair.
  const [savePhase, setSavePhase] = useState<"idle" | "saving" | "retrying" | "error_transient" | "error_validation">("idle");

  // step: personal
  const [name, setName] = useState("");
  const [day, setDay] = useState("");
  const [month, setMonth] = useState("");
  const [year, setYear] = useState("");
  const [country, setCountry] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [acceptedDisclaimer, setAcceptedDisclaimer] = useState(false);

  // step: demo
  const [demoTab, setDemoTab] = useState<DemoTab | null>(null);

  // step: broker (same real mechanisms the old quick onboarding already used)
  const [brokerChoice, setBrokerChoice] = useState<"yes" | "no" | "later" | null>(null);
  const [brokerModalOpen, setBrokerModalOpen] = useState(false);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [screenshotAnalyzing, setScreenshotAnalyzing] = useState(false);
  const [screenshotPreview, setScreenshotPreview] = useState<ExtractedPos[] | null>(null);
  const [screenshotMsg, setScreenshotMsg] = useState("");
  const [connectedCount, setConnectedCount] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Guards handlePersonalSubmit/handleFinish against a rapid double-tap
  // firing two requests before the `loading` state re-render lands (the
  // `!loading` check in canSubmitPersonal alone isn't enough — both clicks
  // can read the same pre-render `loading=false` closure). Mirror of
  // mobile's submittingRef.
  const submittingRef = useRef(false);

  // step: plan
  const [pricingOpen, setPricingOpen] = useState(false);
  // Card-on-file 30-day trial (opt-in, alongside — never instead of — the
  // no-card trial below): true while the embedded Stripe SetupIntent form
  // is shown in place of the two plan cards.
  const [cardTrialMode, setCardTrialMode] = useState(false);

  useEffect(() => { if (!authRestoring && !isAuthenticated) router.push("/"); }, [isAuthenticated, authRestoring]);

  // Must run on every render, before any early return below — a hook
  // placed after a conditional `return` fires in some renders and not
  // others, which React treats as "rendered fewer hooks than expected"
  // and crashes the whole page (React error #310, found live 2027-01-01).
  const preRegIntent = readOnboardingGoal();
  const defaultDemoTab = useMemo(() => demoTabForGoal(preRegIntent), [preRegIntent]);

  // step: broker — same hook-before-any-early-return reasoning as above.
  const handleScreenshotFile = useCallback(async (file: File) => {
    setScreenshotAnalyzing(true);
    setScreenshotPreview(null);
    setScreenshotMsg("");
    try {
      const base64 = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(",")[1]);
        reader.readAsDataURL(file);
      });
      const res = await marketApi.analyzeScreenshot(base64, file.type || "image/jpeg", "USD");
      const positions: ExtractedPos[] = res.data.positions || [];
      if (!positions.length) {
        setScreenshotMsg(t("onboardingQuick.importNoneFound"));
      } else {
        setScreenshotPreview(positions);
      }
    } catch {
      setScreenshotMsg(t("onboardingQuick.importScanError"));
    } finally {
      setScreenshotAnalyzing(false);
    }
  }, [t]);

  // Resolve where to resume exactly once, on mount — a completed account
  // (onboarding_completed_at set) bounces straight to Home instead of
  // ever rendering a step; this is a belt-and-suspenders guard alongside
  // the route-level fixes elsewhere in this initiative.
  useEffect(() => {
    profileApi.get()
      .then((res) => {
        const p = res.data as UserProfile;
        if (p.onboarding_completed_at) {
          const destination = destinationForGoal(readOnboardingGoal());
          clearOnboardingGoal();
          window.location.href = destination;
          return;
        }
        setLocalProfile(p);
        // A dropped step-02 submit (network blip, the 2027-01-01 missing-
        // column incident, a closed tab) must never force retyping
        // everything — fall back to the local draft for whatever the
        // server doesn't already have, never overwrite what it does.
        const draft = loadPersonalDraft(userId);
        setName(p.name && p.name !== "Inversor" && p.name !== "Investor" ? p.name : draft?.name || "");
        if (p.birth_date) {
          const [y, m, d] = p.birth_date.split("-");
          setYear(y); setMonth(String(parseInt(m, 10))); setDay(String(parseInt(d, 10)));
        } else if (draft?.day && draft?.month && draft?.year) {
          setDay(draft.day); setMonth(draft.month); setYear(draft.year);
        }
        if (p.country) setCountry(p.country);
        else if (draft?.country) setCountry(draft.country);
        if (draft?.acceptedTerms) setAcceptedTerms(true);
        if (draft?.acceptedDisclaimer) setAcceptedDisclaimer(true);
        setStep(resumeStep(p));
      })
      .catch(() => setStep("welcome"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autosave the step-02 draft as the user types — `step === null` guards
  // against overwriting a real draft with blank initial state before the
  // mount effect above has finished resolving it.
  useEffect(() => {
    if (step === null) return;
    savePersonalDraft(userId, { name, day, month, year, country, acceptedTerms, acceptedDisclaimer });
  }, [step, userId, name, day, month, year, country, acceptedTerms, acceptedDisclaimer]);

  if (authRestoring || step === null) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: "var(--bg)" }}>
        <div className="w-8 h-8 rounded-full border-2 animate-spin" style={{ borderColor: "var(--border)", borderTopColor: "var(--accent)" }} />
      </div>
    );
  }
  if (!isAuthenticated) return null;

  const birthDateValid = (() => {
    const d = parseInt(day), m = parseInt(month), y = parseInt(year);
    if (!d || !m || !y) return false;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return false;
    const ageMs = Date.now() - dt.getTime();
    return ageMs >= 18 * 365.25 * 86_400_000 && ageMs <= 90 * 365.25 * 86_400_000;
  })();
  const birthDateStr = birthDateValid ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : "";
  const canSubmitPersonal = birthDateValid && !!country && acceptedTerms && acceptedDisclaimer && !loading;

  // Fall back to "arthur" (always relevant, regardless of intent) rather
  // than leaving no tab selected — a user who skipped the pre-signup
  // intent picker would otherwise land on a bare, unhighlighted row.
  const activeDemoTab = demoTab ?? defaultDemoTab ?? "arthur";

  async function savePatch(patch: Record<string, unknown>): Promise<UserProfile | null> {
    try {
      const res = await profileApi.update(patch);
      setLocalProfile(res.data);
      return res.data as UserProfile;
    } catch {
      // A marker/preference write failing must never block onboarding —
      // worst case the user re-answers that one thing on their next visit.
      return null;
    }
  }

  function goTo(next: OnboardingStepKey) {
    setError("");
    setStep(next);
  }

  // Every step but "welcome" (nothing before it) and "done" (not in
  // DOT_STEPS — a finished flow doesn't un-finish) can step back. Profile
  // writes (handlePersonalSubmit, savePatch) are all upsert-safe, so
  // re-visiting and re-submitting a prior step is never destructive.
  function goBack() {
    const idx = DOT_STEPS.indexOf(step as OnboardingStepKey);
    if (idx > 0) goTo(DOT_STEPS[idx - 1]);
  }

  // ── step: welcome ─────────────────────────────────────────────────────
  function handleWelcomeContinue() {
    goTo("personal");
  }

  // ── step: personal — creates the profile row (no trial started here) ───
  // Fase 4 (2027-01-01 incident brief): every message here must reflect
  // what's actually true. "Retrying" only shows once a real attempt has
  // already failed — never invented busywork. The transient-failure copy
  // can honestly say "your data is saved on this device" because the
  // autosave effect above really does persist every field to localStorage
  // on every change, not just here.
  async function handlePersonalSubmit() {
    if (!canSubmitPersonal || submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true); setError(""); setSavePhase("saving");
    const payload: Record<string, unknown> = {
      ...(name.trim() ? { name: name.trim() } : {}),
      birth_date: birthDateStr,
      country,
      terms_accepted_at: new Date().toISOString(),
      terms_version: TERMS_VERSION,
      language,
    };
    const attempt = async (n: number): ReturnType<typeof profileApi.create> => {
      try {
        return await profileApi.create(payload);
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        // Retryable: no response at all (network/timeout), or a transient
        // upstream status — 429/502/503/504. Never retry a definitive
        // validation/auth/4xx-other error.
        const isTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
        if (isTransient && n < 2) {
          setSavePhase("retrying");
          await new Promise((r) => setTimeout(r, 800 * (n + 1)));
          return attempt(n + 1);
        }
        throw err;
      }
    };
    try {
      const res = await attempt(0);
      setLocalProfile(res.data);
      setProfile(res.data);
      clearPersonalDraft(userId);
      setSavePhase("idle");
      goTo("goals");
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401) {
        // The global session-expired banner + auth redirect (see the
        // isAuthenticated effect above) already tell the user what
        // happened — a second, onboarding-specific error here would just
        // be confusing noise on top of that.
        setSavePhase("idle");
        return;
      }
      const wasTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
      if (wasTransient) {
        setError(t("onboarding8.errorTransientKeptLocally"));
        setSavePhase("error_transient");
      } else {
        const raw = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
        const msg = typeof raw === "string" ? raw : Array.isArray(raw) ? String(raw[0]?.msg ?? "") : "";
        const isValidationShape = Array.isArray(raw) || status === 422 || status === 400;
        setError(
          msg && isSafeUserFacingError(msg) ? msg
            : isValidationShape ? t("onboarding8.errorValidation")
            : t("onboarding8.errorGeneric")
        );
        setSavePhase("error_validation");
      }
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  }

  // ── step: goals — educational objective, NOT the pre-reg browsing intent ─
  async function handleGoalsSelect(objective: OnboardingObjective) {
    setLoading(true);
    const patched = await savePatch(withOnboardingObjective(profile, objective));
    setLoading(false);
    if (patched) setProfile(patched);
    goTo("tools");
  }

  // ── step: tools — visual only, marker-only write (non-blocking) ─────────
  function handleToolsContinue() {
    savePatch(withStepMarked(profile, "tools"));
    goTo("demo");
  }

  // ── step: demo ────────────────────────────────────────────────────────
  function handleDemoContinue() {
    savePatch(withStepMarked(profile, "demo"));
    goTo("broker");
  }

  // ── step: broker — same real import mechanisms as before, just grouped
  // (handleScreenshotFile itself now declared above, before the early
  // returns — see the hook-order comment near the top of this component)
  function confirmImportedPositions() {
    if (!screenshotPreview) return;
    screenshotPreview.forEach((p) => {
      if (p.shares && p.shares > 0) {
        addPosition({ ticker: p.ticker, name: p.name, shares: p.shares, avgPrice: p.avg_price || 0 });
      }
    });
    setConnectedCount((c) => c + screenshotPreview.length);
    setScreenshotPreview(null);
    finishBrokerStep(true);
  }

  async function finishBrokerStep(connected: boolean) {
    const patch = withStepMarked(profile, "broker");
    const extra = connected ? { has_broker: true, has_investments: true } : {};
    const patched = await savePatch({ ...patch, ...extra });
    if (patched) setProfile(patched);
    goTo("plan");
  }

  function handleBrokerChoice(choice: "yes" | "no" | "later") {
    setBrokerChoice(choice);
    if (choice === "yes") return; // stays on this step, shows the connect UI
    if (choice === "no") {
      savePatch({ ...withStepMarked(profile, "broker"), has_broker: false, has_investments: false }).then((p) => { if (p) setProfile(p); });
    } else {
      savePatch(withStepMarked(profile, "broker")).then((p) => { if (p) setProfile(p); });
    }
    goTo("plan");
  }

  // ── step: plan ────────────────────────────────────────────────────────
  function handlePlanContinue() {
    savePatch(withStepMarked(profile, "plan"));
    goTo("done");
  }

  // Card saved (SetupIntent confirmed) — the trial itself already started
  // in Stripe (trial_period_days=30) and premium is granted by the
  // webhook's invoice.payment_succeeded for the $0 trial invoice.
  // syncSubscription is a best-effort nudge in case that webhook hasn't
  // landed yet by the time "done" calls /billing/status — same safety net
  // already used after the regular (non-trial) checkout.
  function handleCardTrialSuccess() {
    billingApi.syncSubscription().catch(() => {});
    handlePlanContinue();
  }

  // ── step: done — the ONLY place the trial starts ─────────────────────
  async function handleFinish() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true); setError(""); setSavePhase("saving");
    // complete-onboarding is idempotent server-side (a no-op once
    // onboarding_completed_at is set — see its docstring), so retrying a
    // transient failure here is safe and never risks a second trial.
    const attempt = async (n: number): ReturnType<typeof profileApi.completeOnboarding> => {
      try {
        return await profileApi.completeOnboarding();
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        const isTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
        if (isTransient && n < 2) {
          setSavePhase("retrying");
          await new Promise((r) => setTimeout(r, 800 * (n + 1)));
          return attempt(n + 1);
        }
        throw err;
      }
    };
    try {
      const res = await attempt(0);
      setLocalProfile(res.data);
      setProfile(res.data);
      useSubscriptionStore.getState().fetchStatus();

      const goal = readOnboardingGoal();
      const genericName = language === "en" ? "Investor" : "Inversor";
      const welcomeMsg = t("onboarding.welcome.messageNoGoal", { name: (profile?.name && profile.name !== genericName ? profile.name : "") || genericName });
      const chat = useChatStore.getState();
      chat.createSession();
      chat.addMessage({ role: "assistant", content: welcomeMsg });

      checkOnboardingActivation();
      try {
        localStorage.setItem("nuvos_ob", "1");
        localStorage.removeItem(`onboarding_draft__${userId || "guest"}`);
      } catch { /* cosmetic only */ }

      const destination = connectedCount > 0 ? "/portfolio" : destinationForGoal(goal);
      clearOnboardingGoal();
      window.location.href = destination;
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401) {
        // Global session-expired banner + auth redirect already cover this.
        setSavePhase("idle");
      } else {
        const isTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
        setError(t("onboarding8.errorGeneric"));
        setSavePhase(isTransient ? "error_transient" : "error_validation");
      }
      setLoading(false);
      submittingRef.current = false;
    }
  }

  const dotIdx = DOT_STEPS.indexOf(step);
  const dots = dotIdx >= 0 && (
    <div className="flex gap-1.5 mb-7">
      {DOT_STEPS.map((s, i) => (
        <div key={s} className="h-[3px] flex-1 rounded-full overflow-hidden" style={{ background: "var(--border)" }}>
          <div
            className="h-full rounded-full transition-all duration-500 ease-out"
            style={{
              width: i <= dotIdx ? "100%" : "0%",
              background: "var(--grad-green)",
              boxShadow: i === dotIdx ? "0 0 10px rgba(0,185,109,0.6)" : "none",
            }}
          />
        </div>
      ))}
    </div>
  );
  const backButton = dotIdx > 0 && (
    <button onClick={goBack} className="flex items-center gap-1 text-xs font-bold mb-3 -mt-1 transition-opacity hover:opacity-70" style={{ color: "var(--muted)" }}>
      <ChevronLeft className="w-3.5 h-3.5" />{t("onboarding8.back")}
    </button>
  );

  return (
    <div className="relative h-screen overflow-y-auto overflow-x-hidden flex items-start justify-center p-5 py-10" style={{ background: "var(--bg)" }}>
      {/* Ambient background — same orbs + line-grid language as the public
          landing page, kept subtle so it frames the card, not competes with it. */}
      <div className="pointer-events-none fixed inset-0">
        <div className="absolute -top-40 -left-40 w-[600px] h-[600px] rounded-full opacity-[0.10] blur-[60px] animate-orb"
             style={{ background: "radial-gradient(circle, #00e887 0%, transparent 70%)" }} />
        <div className="absolute top-1/3 -right-40 w-[500px] h-[500px] rounded-full opacity-[0.06] blur-[60px] animate-orb"
             style={{ background: "radial-gradient(circle, #3b82f6 0%, transparent 70%)", animationDelay: "-4s" }} />
        <div className="line-grid absolute inset-0 opacity-[0.15]" />
      </div>

      <div className="relative w-full max-w-[1040px] flex items-center justify-center gap-16 my-auto">
        {/* Desktop-only (lg+) editorial panel — balances the wide viewport
            beside the card below, which otherwise sits alone in a mostly
            empty canvas at desktop widths. */}
        <div className="hidden lg:block flex-1 max-w-[440px]">
          {step && <OnboardingLeftPanel step={step} t={t} />}
        </div>

        <div className="glass-strong relative w-full max-w-[480px] shrink-0 rounded-3xl p-7 animate-fade-in-up" style={{ boxShadow: "0 40px 100px -30px rgba(0,0,0,0.6)" }}>
        {backButton}
        {dots}

        {step === "welcome" && (
          <div className="text-center">
            {/* Abstract market+AI composition — code-drawn, not a stock
                illustration, so it matches the brand's exact palette and
                never needs an external asset. */}
            <div className="relative h-20 mb-5 -mt-1" aria-hidden="true">
              <svg viewBox="0 0 280 80" className="w-full h-full overflow-visible animate-fade-in-up">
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

            <div className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 mb-4 animate-fade-in-up"
                 style={{ background: "rgba(0,185,109,0.1)", border: "1px solid rgba(0,185,109,0.25)" }}>
              <Sparkles className="w-3 h-3" style={{ color: "var(--accent-l)" }} />
              <span className="text-[11px] font-bold" style={{ color: "var(--accent-l)" }}>NUVOS</span>
            </div>

            <h1 className="text-2xl font-black tracking-tight leading-[1.15] mb-3 animate-fade-in-up stagger-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.welcome.title")}<br />
              <span className="gradient-text">{t("onboarding8.welcome.titleAccent")}</span>
            </h1>
            <p className="text-sm mb-6 animate-fade-in-up stagger-2" style={{ color: "var(--muted)" }}>{t("onboarding8.welcome.subtitle")}</p>
            <div className="space-y-2.5 text-left mb-7 animate-fade-in-up stagger-3">
              {["bullet1", "bullet2", "bullet3"].map((k) => (
                <div key={k} className="flex items-start gap-2.5">
                  <div className="w-4 h-4 rounded-full mt-0.5 shrink-0 flex items-center justify-center" style={{ background: "rgba(0,185,109,0.14)" }}>
                    <div className="w-1.5 h-1.5 rounded-full" style={{ background: "var(--accent-l)" }} />
                  </div>
                  <span className="text-sm" style={{ color: "var(--sub)" }}>{t(`onboarding8.welcome.${k}`)}</span>
                </div>
              ))}
            </div>
            <button onClick={handleWelcomeContinue} className="btn-primary w-full mb-3 animate-fade-in-up stagger-4">{t("onboarding8.welcome.cta")}</button>
            <button onClick={handleWelcomeContinue} className="w-full text-xs font-semibold py-1 transition-opacity hover:opacity-70" style={{ color: "var(--dim)" }}>
              {t("onboarding8.welcome.skip")}
            </button>
          </div>
        )}

        {step === "personal" && (
          <>
            <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.personal.title")}
            </h1>
            <p className="text-sm mb-6" style={{ color: "var(--muted)" }}>{t("onboarding8.personal.subtitle")}</p>
            <div className="space-y-5">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider mb-2" style={{ color: "var(--muted)" }}>
                  {t("onboarding8.personal.nameLabel")}
                </label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)}
                       placeholder={t("onboarding8.personal.namePlaceholder")}
                       className="input-premium" />
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider mb-2" style={{ color: "var(--muted)" }}>
                  {t("onboarding8.personal.birthDateLabel")}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <select value={day} onChange={(e) => setDay(e.target.value)}
                          className="input-premium onboarding-select"
                          style={{ color: day ? "var(--text)" : "var(--dim)" }}>
                    <option value="">{t("onboarding.step0.day")}</option>
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={String(d)}>{d}</option>)}
                  </select>
                  <select value={month} onChange={(e) => setMonth(e.target.value)}
                          className="input-premium onboarding-select"
                          style={{ color: month ? "var(--text)" : "var(--dim)" }}>
                    <option value="">{t("onboarding.step0.month")}</option>
                    {MONTHS.map((m, i) => <option key={i + 1} value={String(i + 1)}>{m}</option>)}
                  </select>
                  <select value={year} onChange={(e) => setYear(e.target.value)}
                          className="input-premium onboarding-select"
                          style={{ color: year ? "var(--text)" : "var(--dim)" }}>
                    <option value="">{t("onboarding.step0.year")}</option>
                    {Array.from({ length: 73 }, (_, i) => (new Date().getFullYear() - 18) - i).map((y) => <option key={y} value={String(y)}>{y}</option>)}
                  </select>
                </div>
                <p className="text-xs mt-1.5" style={{ color: "var(--dim)" }}>{t("onboarding8.personal.birthDateHint")}</p>
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider mb-2" style={{ color: "var(--muted)" }}>
                  {t("onboarding8.personal.countryLabel")}
                </label>
                <select value={country} onChange={(e) => setCountry(e.target.value)}
                        className="input-premium onboarding-select w-full"
                        style={{ color: country ? "var(--text)" : "var(--dim)" }}>
                  <option value="">{t("onboarding8.personal.countryPlaceholder")}</option>
                  {Object.entries(COUNTRIES).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                </select>
              </div>

              <label className="flex items-start gap-3 cursor-pointer group">
                <div className={`onboarding-checkbox mt-0.5 w-5 h-5 rounded-md border-2 shrink-0 flex items-center justify-center ${acceptedTerms ? "checked" : ""}`}
                     style={{ borderColor: acceptedTerms ? "var(--accent)" : "var(--border-s)", background: acceptedTerms ? "var(--grad-green)" : "transparent" }}
                     onClick={() => setAcceptedTerms((v) => !v)}>
                  {acceptedTerms && <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3"><path d="M2 6l3 3 5-5" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                </div>
                <span className="text-xs leading-relaxed" style={{ color: "var(--sub)" }}>
                  {t("onboarding.legal.acceptTermsPrefix")}{" "}
                  <a href="/terms" target="_blank" style={{ color: "var(--accent-l)", textDecoration: "underline" }}>{t("onboarding.legal.termsLink")}</a>
                  {" "}{t("onboarding.legal.and")}{" "}
                  <a href="/privacy" target="_blank" style={{ color: "var(--accent-l)", textDecoration: "underline" }}>{t("onboarding.legal.privacyLink")}</a>.
                </span>
              </label>
              <label className="flex items-start gap-3 cursor-pointer group">
                <div className={`onboarding-checkbox mt-0.5 w-5 h-5 rounded-md border-2 shrink-0 flex items-center justify-center ${acceptedDisclaimer ? "checked" : ""}`}
                     style={{ borderColor: acceptedDisclaimer ? "var(--accent)" : "var(--border-s)", background: acceptedDisclaimer ? "var(--grad-green)" : "transparent" }}
                     onClick={() => setAcceptedDisclaimer((v) => !v)}>
                  {acceptedDisclaimer && <svg viewBox="0 0 12 12" fill="none" className="w-3 h-3"><path d="M2 6l3 3 5-5" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                </div>
                <span className="text-xs leading-relaxed" style={{ color: "var(--sub)" }}>
                  {t("onboarding.legal.understandPrefix")}{" "}
                  <strong style={{ color: "var(--text)" }}>{t("onboarding.legal.understandEmphasis")}</strong>
                  {t("onboarding.legal.understandSuffix")}
                </span>
              </label>

              {savePhase === "retrying" && (
                <div className="rounded-xl px-4 py-3 text-sm animate-fade-in" style={{ background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>{t("onboarding8.retrying")}</div>
              )}
              {error && (
                <div className="onboarding-shake rounded-xl px-4 py-3 text-sm" style={{ background: "rgba(244,63,94,0.08)", border: "1px solid rgba(244,63,94,0.25)", color: "#f87171" }}>{error}</div>
              )}

              <button onClick={handlePersonalSubmit} disabled={!canSubmitPersonal} className="btn-primary w-full flex items-center justify-center gap-2">
                {loading
                  ? <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full shrink-0" style={{ animation: "spin 0.7s linear infinite" }} />{t("onboarding8.saving")}</>
                  : t("onboarding8.personal.continueButton")}
              </button>
            </div>
          </>
        )}

        {step === "goals" && (
          <>
            <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.goals.title")}
            </h1>
            <p className="text-sm mb-6" style={{ color: "var(--muted)" }}>{t("onboarding8.goals.subtitle")}</p>
            <div className="space-y-2.5">
              {([
                ["learn_analyze", "learnAnalyze", "learnAnalyzeHint", GraduationCap, "#60a5fa"],
                ["improve_decisions", "improveDecisions", "improveDecisionsHint", Target, "var(--accent-l)"],
                ["deepen_knowledge", "deepenKnowledge", "deepenKnowledgeHint", Compass, "#a78bfa"],
              ] as const).map(([key, labelKey, hintKey, Icon, color], i) => (
                <button key={key} disabled={loading} onClick={() => handleGoalsSelect(key)}
                        className="animate-fade-in-up w-full flex items-center gap-3.5 text-left rounded-2xl p-4 transition-all hover:-translate-y-0.5"
                        style={{ background: "var(--raised)", border: "1px solid var(--border)", animationDelay: `${i * 0.06}s` }}
                        onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--accent)"; e.currentTarget.style.boxShadow = "0 8px 24px -12px rgba(0,185,109,0.35)"; }}
                        onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.boxShadow = "none"; }}>
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "rgba(255,255,255,0.05)" }}>
                    <Icon className="w-5 h-5" style={{ color }} />
                  </div>
                  <div>
                    <span className="block text-sm font-bold" style={{ color: "var(--text)" }}>{t(`onboarding8.goals.${labelKey}`)}</span>
                    <span className="block text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t(`onboarding8.goals.${hintKey}`)}</span>
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {step === "tools" && (
          <>
            <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.tools.title")}
            </h1>
            <p className="text-sm mb-6" style={{ color: "var(--muted)" }}>{t("onboarding8.tools.subtitle")}</p>
            {/* Editorial layout, not 4 identical cards — Arthur is the
                anchor product so it leads, bigger and alone; the other
                three are secondary, in a smaller row below. */}
            <div className="rounded-2xl p-5 mb-3 animate-fade-in-up relative overflow-hidden" style={{ background: "linear-gradient(135deg, rgba(167,139,250,0.1) 0%, var(--raised) 60%)", border: "1px solid rgba(167,139,250,0.25)" }}>
              <div className="w-11 h-11 rounded-xl flex items-center justify-center mb-3" style={{ background: "rgba(167,139,250,0.16)" }}>
                <Brain className="w-6 h-6" style={{ color: "#a78bfa" }} />
              </div>
              <span className="block text-base font-black" style={{ color: "var(--text)" }}>{t("onboarding8.tools.arthur")}</span>
              <span className="block text-xs mt-1 leading-snug max-w-[85%]" style={{ color: "var(--muted)" }}>{t("onboarding8.tools.arthurHint")}</span>
            </div>
            <div className="grid grid-cols-3 gap-2 mb-6">
              {([
                [RadarIcon, "radar", "radarHint", "#60a5fa"],
                [GraduationCap, "academy", "academyHint", "#f59e0b"],
                [ListChecks, "lists", "listsHint", "var(--accent-l)"],
              ] as const).map(([Icon, labelKey, hintKey, color], i) => (
                <div key={labelKey} className="animate-fade-in-up rounded-xl p-3" style={{ background: "var(--raised)", border: "1px solid var(--border)", animationDelay: `${0.1 + i * 0.06}s` }}>
                  <Icon className="w-4 h-4 mb-2" style={{ color }} />
                  <span className="block text-[12px] font-bold leading-tight" style={{ color: "var(--text)" }}>{t(`onboarding8.tools.${labelKey}`)}</span>
                  <span className="block text-[10px] mt-0.5 leading-snug" style={{ color: "var(--muted)" }}>{t(`onboarding8.tools.${hintKey}`)}</span>
                </div>
              ))}
            </div>
            <button onClick={handleToolsContinue} className="btn-primary w-full">{t("onboarding8.tools.continueButton")}</button>
          </>
        )}

        {step === "demo" && (
          <>
            <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.demo.title")}
            </h1>
            <p className="text-sm mb-5" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.subtitle")}</p>
            <div className="flex flex-wrap gap-1.5 mb-5">
              {([
                ["arthur", "tabArthur", Brain],
                ["company", "tabCompany", TrendingUp],
                ["portfolio", "tabPortfolio", PieChartIcon],
                ["etf", "tabEtf", LineChart],
                ["academy", "tabAcademy", GraduationCap],
              ] as const).map(([tab, labelKey, Icon]) => (
                <button key={tab} onClick={() => setDemoTab(tab)}
                        className="shrink-0 flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-[12px] font-bold"
                        style={{
                          background: activeDemoTab === tab ? "rgba(0,185,109,0.14)" : "var(--card-2)",
                          border: `1px solid ${activeDemoTab === tab ? "var(--accent)" : "var(--border)"}`,
                          color: activeDemoTab === tab ? "var(--accent-l)" : "var(--sub)",
                        }}>
                  <Icon className="w-3.5 h-3.5" />{t(`onboarding8.demo.${labelKey}`)}
                </button>
              ))}
            </div>
            {/* Browser-chrome mockup — same composition as the landing
                hero's product shot, so the demo reads as real product,
                not a loose floating widget. */}
            <div className="rounded-2xl overflow-hidden mb-6 animate-fade-in-up" style={{ border: "1px solid var(--border-s)", boxShadow: "0 20px 50px -20px rgba(0,0,0,0.5)" }}>
              <div className="flex items-center gap-1.5 px-3.5 py-2.5" style={{ borderBottom: "1px solid var(--border)", background: "var(--card-2)" }}>
                <span className="w-2 h-2 rounded-full" style={{ background: "#f43f5e" }} />
                <span className="w-2 h-2 rounded-full" style={{ background: "#f59e0b" }} />
                <span className="w-2 h-2 rounded-full" style={{ background: "#00e887" }} />
                <span className="ml-2.5 text-[10px] font-semibold" style={{ color: "var(--dim)" }}>app.nuvosai.com</span>
              </div>
              <div className="p-4" style={{ background: "var(--card-2)" }}>
                {activeDemoTab === "arthur" && (
                  <ArthurDemo question={t("join.demo.arthur.question")} reply={t("join.demo.arthur.reply")} replayLabel={t("join.demo.arthur.replay")} />
                )}
                {activeDemoTab === "company" && <FairValueDemo t={t} />}
                {activeDemoTab === "portfolio" && <PortfolioXRayDemo t={t} />}
                {activeDemoTab === "etf" && <EtfLookThroughDemo t={t} />}
                {activeDemoTab === "academy" && <AcademyDemo t={t} />}
                {!activeDemoTab && <p className="text-xs text-center py-6" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.subtitle")}</p>}
              </div>
            </div>
            <button onClick={handleDemoContinue} className="btn-primary w-full">{t("onboarding8.demo.continueButton")}</button>
          </>
        )}

        {step === "broker" && (
          <>
            {brokerChoice === "yes" && (
              <button onClick={() => setBrokerChoice(null)} className="flex items-center gap-1 text-xs font-bold mb-4" style={{ color: "var(--muted)" }}>
                <ChevronLeft className="w-3.5 h-3.5" />{t("onboarding8.back")}
              </button>
            )}
            <p className="text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: "var(--accent-l)" }}>{t("onboarding8.broker.eyebrow")}</p>
            <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.broker.title")}
            </h1>
            <p className="text-sm mb-5" style={{ color: "var(--muted)" }}>{t("onboarding8.broker.subtitle")}</p>

            {brokerChoice !== "yes" && (
              <>
                <div className="flex items-center justify-center gap-4 mb-5 py-2" aria-hidden="true">
                  {["ibkr", "schwab", "robinhood", "gbm", "actinver"].map((logo, i) => (
                    <img key={logo} src={`/brokers/${logo}.png`} alt=""
                         className="h-5 w-auto object-contain animate-float"
                         style={{ opacity: 0.45, filter: "grayscale(1)", animationDelay: `${i * 0.3}s`, animationDuration: `${4 + i * 0.4}s` }} />
                  ))}
                </div>
                <div className="space-y-2.5">
                  <button onClick={() => handleBrokerChoice("yes")}
                          className="w-full flex items-center gap-3 text-left rounded-2xl p-4 transition-all hover:-translate-y-0.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                    <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.12)" }}>
                      <Link2 className="w-4.5 h-4.5" style={{ color: "var(--accent-l)" }} />
                    </div>
                    <div>
                      <span className="block text-sm font-bold" style={{ color: "var(--text)" }}>{t("onboarding8.broker.yes")}</span>
                      <span className="block text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("onboarding8.broker.yesHint")}</span>
                    </div>
                  </button>
                  <button onClick={() => handleBrokerChoice("no")}
                          className="w-full text-left rounded-2xl p-4 transition-all hover:-translate-y-0.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                    <span className="block text-sm font-bold" style={{ color: "var(--text)" }}>{t("onboarding8.broker.no")}</span>
                    <span className="block text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("onboarding8.broker.noHint")}</span>
                  </button>
                  <button onClick={() => handleBrokerChoice("later")}
                          className="w-full text-left rounded-2xl p-4 transition-all hover:-translate-y-0.5" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                    <span className="block text-sm font-bold" style={{ color: "var(--text)" }}>{t("onboarding8.broker.later")}</span>
                    <span className="block text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("onboarding8.broker.laterHint")}</span>
                  </button>
                </div>
              </>
            )}

            {brokerChoice === "yes" && (
              <>
                {connectedCount > 0 && (
                  <div className="rounded-xl px-4 py-3 mb-4 text-sm" style={{ background: "rgba(0,185,109,0.08)", border: "1px solid rgba(0,185,109,0.25)", color: "var(--accent-l)" }}>
                    ✓ {t("onboardingQuick.importedCount", { count: connectedCount })}
                  </div>
                )}
                {screenshotPreview ? (
                  <div className="rounded-2xl p-4 mb-4" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                    <p className="text-xs font-bold mb-3" style={{ color: "var(--text)" }}>{t("onboardingQuick.importFoundCount", { count: screenshotPreview.length })}</p>
                    <div className="space-y-2 mb-4">
                      {screenshotPreview.map((p, i) => (
                        <div key={`${p.ticker}-${i}`} className="flex justify-between text-sm">
                          <span style={{ color: "var(--text)" }}>{p.ticker} · {p.shares ?? "?"} acc.</span>
                          <span style={{ color: "var(--muted)" }}>${(p.avg_price || 0).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                    <button onClick={confirmImportedPositions} className="btn-primary w-full">
                      {t("onboardingQuick.confirmImport", { count: screenshotPreview.length })}
                    </button>
                  </div>
                ) : (
                  <>
                    <input ref={fileInputRef} type="file" accept="image/*,.pdf" className="hidden"
                           onChange={(e) => { const f = e.target.files?.[0]; if (f) handleScreenshotFile(f); }} />
                    <button onClick={() => fileInputRef.current?.click()} disabled={screenshotAnalyzing}
                            className="btn-primary w-full flex items-center justify-center gap-2 mb-2">
                      <Upload className="w-4 h-4" />
                      {screenshotAnalyzing ? t("onboardingQuick.importAnalyzing") : t("onboardingQuick.importScreenshotCta")}
                    </button>
                    {screenshotMsg && <p className="text-xs mb-2" style={{ color: "#f87171" }}>{screenshotMsg}</p>}
                    <button onClick={() => setTutorialOpen(true)}
                            className="w-full flex items-center justify-center gap-1.5 py-2 mb-4 text-xs font-semibold" style={{ color: "var(--accent-l)" }}>
                      <PlayCircle className="w-3.5 h-3.5" />{t("onboardingQuick.watchTutorial")}
                    </button>
                    <EmailImportCard />
                    <p className="text-[11px] font-bold uppercase tracking-wider mt-5 mb-2" style={{ color: "var(--muted)" }}>{t("onboardingQuick.orConnectDirect")}</p>
                    <button onClick={() => setBrokerModalOpen(true)} className="btn-ghost w-full rounded-xl py-3 text-sm font-bold mb-4"
                            style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)", color: "var(--text)" }}>
                      {t("brokerConnectModal.title")}
                    </button>
                  </>
                )}
                <button onClick={() => finishBrokerStep(connectedCount > 0)} className="w-full text-center text-xs font-semibold py-2" style={{ color: "var(--dim)" }}>
                  {t("onboardingQuick.skipForNow")}
                </button>
              </>
            )}
          </>
        )}

        {step === "plan" && (
          <>
            {cardTrialMode ? (
              <>
                <button onClick={() => setCardTrialMode(false)} className="flex items-center gap-1 text-xs font-bold mb-4" style={{ color: "var(--muted)" }}>
                  <ChevronLeft className="w-3.5 h-3.5" />{t("onboarding8.back")}
                </button>
                <h1 className="text-xl font-black tracking-tight mb-3" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
                  {t("onboarding8.plan.cardTrialTitle")}
                </h1>
                <div className="flex items-center gap-2.5 rounded-2xl px-4 py-3 mb-4" style={{ background: "rgba(0,185,109,0.1)", border: "1px solid rgba(0,185,109,0.3)" }}>
                  <ShieldCheck className="w-5 h-5 shrink-0" style={{ color: "var(--accent-l)" }} />
                  <span className="text-sm font-black tracking-tight" style={{ color: "var(--accent-l)" }}>{t("onboarding8.plan.cardTrialBanner")}</span>
                </div>
                <p className="text-xs mb-5" style={{ color: "var(--dim)" }}>{t("onboarding8.plan.cardTrialNote")}</p>
                <div className="-mx-7">
                  <EmbeddedCheckout
                    mode="setup"
                    createIntent={() => billingApi.createEmbeddedSubscription("monthly", undefined, true).then((r) => r.data)}
                    returnUrl={`${window.location.origin}/onboarding/quick`}
                    onBack={() => setCardTrialMode(false)}
                    onSuccess={handleCardTrialSuccess}
                    payCtaLabel={t("onboarding8.plan.cardTrialCta")}
                  />
                </div>
              </>
            ) : (
              <>
                <h1 className="text-xl font-black tracking-tight mb-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
                  {t("onboarding8.plan.title")}
                </h1>
                <p className="text-sm mb-6" style={{ color: "var(--muted)" }}>{t("onboarding8.plan.subtitle")}</p>
                <div className="grid grid-cols-2 gap-2.5 mb-5 items-start">
                  <div className="rounded-2xl p-4" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                    <span className="block text-sm font-black mb-2" style={{ color: "var(--text)" }}>{t("onboarding8.plan.freeTitle")}</span>
                    <span className="block text-[11px] leading-snug mb-1" style={{ color: "var(--muted)" }}>{t("onboarding8.plan.freeBullet1")}</span>
                    <span className="block text-[11px] leading-snug" style={{ color: "var(--muted)" }}>{t("onboarding8.plan.freeBullet2")}</span>
                  </div>
                  <div className="relative rounded-2xl p-4" style={{ background: "linear-gradient(135deg, rgba(0,185,109,0.1) 0%, rgba(0,100,200,0.04) 100%)", border: "1px solid var(--accent)", boxShadow: "0 8px 30px -12px rgba(0,185,109,0.4)" }}>
                    <span className="absolute -top-2.5 right-3 rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wide animate-pulse-glow" style={{ background: "var(--grad-green)", color: "#03130b" }}>
                      30 {language === "en" ? "days free" : "días gratis"}
                    </span>
                    <span className="block text-sm font-black mb-2" style={{ color: "var(--accent-l)" }}>{t("onboarding8.plan.premiumTitle")}</span>
                    <span className="block text-[11px] leading-snug mb-1" style={{ color: "var(--sub)" }}>{t("onboarding8.plan.premiumBullet1")}</span>
                    <span className="block text-[11px] leading-snug mb-1" style={{ color: "var(--sub)" }}>{t("onboarding8.plan.premiumBullet2")}</span>
                    <span className="block text-[11px] font-bold leading-snug" style={{ color: "var(--accent-l)" }}>{t("onboarding8.plan.premiumBullet3")}</span>
                  </div>
                </div>

                {/* Card-on-file trial — primary, but opt-in: the no-card
                    trial right below it is just as reachable with one tap.
                    Only offered when the profile we already have in memory
                    shows this account has never had a trial — the backend
                    guard (one trial per account, same rule /billing/status
                    already enforces for the no-card path) would otherwise
                    reject it for a returning/lapsed-trial account, and a
                    button that can fail is worse than one that's simply not
                    shown: this CTA must always succeed when it's visible. */}
                {!profile?.trial_started_at && (
                  <>
                    <button onClick={() => setCardTrialMode(true)} className="btn-primary w-full mb-2">
                      {t("onboarding8.plan.cardTrialCta")}
                    </button>
                    <p className="text-[11px] text-center leading-snug mb-4" style={{ color: "var(--dim)" }}>{t("onboarding8.plan.cardTrialHint")}</p>

                    <div className="flex items-center gap-3 mb-4" aria-hidden="true">
                      <div className="h-px flex-1" style={{ background: "var(--border)" }} />
                      <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color: "var(--dim)" }}>{t("onboarding8.plan.or")}</span>
                      <div className="h-px flex-1" style={{ background: "var(--border)" }} />
                    </div>
                  </>
                )}

                <button onClick={handlePlanContinue} className="w-full rounded-xl py-3 text-sm font-bold mb-2" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid var(--border)", color: "var(--text)" }}>
                  {t("onboarding8.plan.continueFree")}
                </button>
                <p className="text-xs leading-relaxed mb-3" style={{ color: "var(--dim)" }}>{t("onboarding8.plan.trialNote")}</p>
                <button onClick={() => setPricingOpen(true)} className="w-full text-center text-xs font-semibold py-1" style={{ color: "var(--accent-l)" }}>
                  {t("onboarding8.plan.viewPlans")}
                </button>
              </>
            )}
          </>
        )}

        {step === "done" && (
          <div className="text-center relative">
            <div className="onboarding-confetti pointer-events-none absolute inset-x-0 top-0 h-0" aria-hidden="true">
              {[10, 22, 35, 48, 60, 72, 85, 95].map((left, i) => (
                <span key={i} style={{
                  left: `${left}%`,
                  background: ["#00e887", "#00b96d", "#3b82f6", "#fbbf24"][i % 4],
                  animationDelay: `${i * 0.08}s`,
                }} />
              ))}
            </div>
            <div className="relative w-16 h-16 mx-auto mb-4 animate-scale-in">
              <div className="absolute inset-0 rounded-2xl animate-pulse-glow" style={{ background: "var(--grad-green)" }} />
              <div className="relative w-full h-full rounded-2xl flex items-center justify-center" style={{ background: "var(--grad-green)" }}>
                <Sparkles className="w-8 h-8" style={{ color: "#03130b" }} />
              </div>
            </div>
            <h1 className="text-xl font-black tracking-tight mb-1 animate-fade-in-up stagger-1" style={{ color: "var(--text)", fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
              {t("onboarding8.done.title", { name: name.trim() || (language === "en" ? "Investor" : "Inversor") })}
            </h1>
            <p className="text-sm mb-7 animate-fade-in-up stagger-2" style={{ color: "var(--muted)" }}>{t("onboarding8.done.subtitle")}</p>
            {savePhase === "retrying" && (
              <div className="rounded-xl px-4 py-3 text-sm mb-4 text-left" style={{ background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.25)", color: "#fbbf24" }}>{t("onboarding8.retrying")}</div>
            )}
            {error && (
              <div className="rounded-xl px-4 py-3 text-sm mb-4 text-left" style={{ background: "rgba(244,63,94,0.08)", border: "1px solid rgba(244,63,94,0.25)", color: "#f87171" }}>{error}</div>
            )}
            <button onClick={handleFinish} disabled={loading} className="btn-primary w-full flex items-center justify-center gap-2">
              {loading
                ? <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full shrink-0" style={{ animation: "spin 0.7s linear infinite" }} />{t("onboarding8.saving")}</>
                : t("onboarding8.done.cta")}
            </button>
          </div>
        )}
        </div>
      </div>

      {brokerModalOpen && (
        <BrokerConnectModal
          onClose={() => setBrokerModalOpen(false)}
          onPositionsImported={(positions) => {
            positions.forEach((p) => { if (p.shares > 0) addPosition({ ticker: p.ticker, name: p.name, shares: p.shares, avgPrice: p.avgPrice }); });
            setConnectedCount((c) => c + positions.length);
            setBrokerModalOpen(false);
          }}
        />
      )}

      {tutorialOpen && (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.75)" }}>
          <div className="w-full max-w-[480px] rounded-2xl overflow-hidden relative" style={{ background: "var(--bg)", border: "1px solid var(--border)" }}>
            <button onClick={() => setTutorialOpen(false)} className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full flex items-center justify-center" style={{ background: "rgba(0,0,0,0.5)" }}>
              <XIcon className="w-4 h-4 text-white" />
            </button>
            <iframe src={TUTORIAL_VIDEO_URL} className="w-full aspect-video block" allow="autoplay; encrypted-media" allowFullScreen />
          </div>
        </div>
      )}

      <PricingModal visible={pricingOpen} onClose={() => setPricingOpen(false)} />
    </div>
  );
}
