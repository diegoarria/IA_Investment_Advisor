"use client";

import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import PremiumBadge from "@/components/PremiumBadge";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  useAuthStore, useProfileStore, useSubscriptionStore, useNotificationStore,
  useThemeStore, useLanguageStore, useGuestGateStore, isGuestUser, msgsRemaining, FREE_MSG_LIMIT, maturityLabel, maturitySignalI18nKey, hasPremiumAccess,
} from "@/lib/store";
import { auth as authApi, billing, insights as insightsApi, mentorLetter as mentorLetterApi, notifications as notifApi, profile as profileApi, referral as referralApi, sync as syncApi, voiceCallsApi, wrapped as wrappedApi } from "@/lib/api";
import { getMentorInfo } from "@/lib/mentorData";
import PaywallModal from "@/components/PaywallModal";
import UsageMeterCard from "@/components/UsageMeterCard";
import AnnualReturnsCard from "@/components/profile/AnnualReturnsCard";
import {
  User, LogOut, X, Sun, Moon, ChevronDown, ChevronUp, ChevronRight, NotebookPen, SlidersHorizontal, Star, BarChart,
  Loader2, Copy, Check, Gift, Users, Share2, Trash2, Phone, Video, Lock,
  Bell, HeadphonesIcon, Download,
  Camera, Globe, Lightbulb, Mail, BookOpen, TrendingUp, TrendingDown, Zap, Clock, Eye, Sparkles, Compass, Flag,
  Gem, Cake, Wallet, PiggyBank, MessageCircle, Send, Archive, type LucideIcon,
} from "lucide-react";
import { getUserLevel, LEVEL_COLOR, getLevelLabel } from "@/lib/userLevel";

const _fmtUSD = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

// Mirrors app/core/wrapped_window.py's is_wrapped_window_open — a local,
// client-side check so the card can decide instantly whether to navigate
// to the real /wrapped page or show the "not available yet" flashcard,
// with no extra round-trip. The backend still enforces the real gate
// (404 wrapped_window_closed) on /api/wrapped/annual, so a client clock
// mismatch at worst shows the wrong one of these two UI states for a
// moment — never a real access bypass.
function isWrappedWindowOpenLocal(d: Date): boolean {
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (month === 12) return day >= 15;
  if (month === 1) return day <= 15;
  return false;
}

function getDuoMetricDefs(t: TFunction): { key: string; label: string; format: (v: any) => string }[] {
  return [
    { key: "current_patrimonio", label: t("profile.duoMetrics.currentWealth"), format: (v) => _fmtUSD(v) },
    { key: "cumulative_return_pct", label: t("profile.duoMetrics.cumulativeReturn"), format: (v) => `${v >= 0 ? "+" : ""}${v}%` },
    { key: "capital_invested", label: t("profile.duoMetrics.capitalInvested"), format: (v) => _fmtUSD(v) },
    { key: "total_operations", label: t("profile.duoMetrics.operations"), format: (v) => `${v}` },
    { key: "consecutive_months_contributing", label: t("profile.duoMetrics.monthsStreak"), format: (v) => `${v}` },
    { key: "days_since_first_investment", label: t("profile.duoMetrics.sinceFirstInvestment"), format: (v) => t("profile.duoMetrics.daysUnit", { count: v }) },
  ];
}

function getLevelOptions(t: TFunction) {
  return [
    { key: "B", label: t("profile.levelBasic"),        icon: BookOpen as LucideIcon,   desc: t("profile.levelBasicDesc") },
    { key: "C", label: t("profile.levelIntermediate"),  icon: TrendingUp as LucideIcon, desc: t("profile.levelIntermediateDesc") },
    { key: "D", label: t("profile.levelAdvanced"),      icon: Zap as LucideIcon,        desc: t("profile.levelAdvancedDesc") },
  ];
}

function getRiskLabel(t: TFunction): Record<string, string> {
  return {
    conservative:           t("profile.riskLabels.conservative"),
    conservative_moderate:  t("profile.riskLabels.conservative_moderate"),
    moderate:               t("profile.riskLabels.moderate"),
    moderate_growth:        t("profile.riskLabels.moderate_growth"),
    growth:                 t("profile.riskLabels.growth"),
    aggressive:              t("profile.riskLabels.aggressive"),
    aggressive_speculative: t("profile.riskLabels.aggressive_speculative"),
    speculative:            t("profile.riskLabels.speculative"),
  };
}

const RISK_COLOR: Record<string, string> = {
  conservative:           "#3b82f6",
  conservative_moderate:  "#22c55e",
  moderate:               "#f59e0b",
  moderate_growth:        "#f97316",
  growth:                 "#f97316",
  aggressive:             "#ef4444",
  aggressive_speculative: "#dc2626",
  speculative:            "#7c3aed",
};

const QUIZ_CATEGORIES = ["Mentalidad", "Horizonte", "Conocimiento", "Riesgo", "Comportamiento"];
function getQuizLabels(t: TFunction): Record<string, Record<string, string>> {
  return {
    q1: t("profile.quizLabels.q1", { returnObjects: true }) as unknown as Record<string, string>,
    q2: t("profile.quizLabels.q2", { returnObjects: true }) as unknown as Record<string, string>,
    q3: t("profile.quizLabels.q3", { returnObjects: true }) as unknown as Record<string, string>,
    q4: t("profile.quizLabels.q4", { returnObjects: true }) as unknown as Record<string, string>,
    q5: t("profile.quizLabels.q5", { returnObjects: true }) as unknown as Record<string, string>,
  };
}
const ANSWER_COLORS: Record<string, string> = { A: "#3b82f6", B: "#22c55e", C: "#f59e0b", D: "#ef4444" };

function riskCategory(rt: string): "conservative" | "moderate" | "aggressive" {
  if (rt.startsWith("conservative")) return "conservative";
  if (rt === "aggressive" || rt.startsWith("aggressive") || rt === "speculative") return "aggressive";
  return "moderate";
}

function getAge(birthDate: string): number {
  if (!birthDate) return 0;
  const sep = birthDate.includes("/") ? "/" : "-";
  const parts = birthDate.split(sep).map(Number);
  const [y, m, d] = sep === "-" ? parts : [parts[2], parts[1], parts[0]];
  const today = new Date();
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return Math.max(0, age);
}

function getRiskDistributions(t: TFunction): Record<string, { label: string; pct: number; color: string }[]> {
  return {
    conservative: [
      { label: t("profile.riskDistributions.conservative.fixedIncome"), pct: 60, color: "#3b82f6" },
      { label: t("profile.riskDistributions.conservative.defensiveStocks"), pct: 30, color: "#22c55e" },
      { label: t("profile.riskDistributions.conservative.liquidityGold"), pct: 10, color: "#f59e0b" },
    ],
    moderate: [
      { label: t("profile.riskDistributions.moderate.diversifiedStocks"), pct: 60, color: "#22c55e" },
      { label: t("profile.riskDistributions.moderate.fixedIncome"), pct: 30, color: "#3b82f6" },
      { label: t("profile.riskDistributions.moderate.alternativesReits"), pct: 10, color: "#a855f7" },
    ],
    aggressive: [
      { label: t("profile.riskDistributions.aggressive.growthStocks"), pct: 75, color: "#22c55e" },
      { label: t("profile.riskDistributions.aggressive.emergingMarkets"), pct: 15, color: "#f59e0b" },
      { label: t("profile.riskDistributions.aggressive.minFixedIncome"), pct: 10, color: "#3b82f6" },
    ],
  };
}

function getRiskMetrics(t: TFunction): Record<string, { label: string; val: string }[]> {
  return {
    conservative: [
      { label: t("profile.riskMetrics.volatility"), val: t("profile.riskMetrics.low") },
      { label: t("profile.riskMetrics.expectedReturn"), val: t("profile.riskMetrics.return4_7") },
      { label: t("profile.riskMetrics.idealHorizon"), val: t("profile.riskMetrics.horizon1_5") },
    ],
    moderate: [
      { label: t("profile.riskMetrics.volatility"), val: t("profile.riskMetrics.medium") },
      { label: t("profile.riskMetrics.expectedReturn"), val: t("profile.riskMetrics.return7_10") },
      { label: t("profile.riskMetrics.idealHorizon"), val: t("profile.riskMetrics.horizon5_10") },
    ],
    aggressive: [
      { label: t("profile.riskMetrics.volatility"), val: t("profile.riskMetrics.high") },
      { label: t("profile.riskMetrics.expectedReturn"), val: t("profile.riskMetrics.return10_15") },
      { label: t("profile.riskMetrics.idealHorizon"), val: t("profile.riskMetrics.horizon10plus") },
    ],
  };
}

const riskETFs: Record<string, string> = {
  conservative: "BND, AGG, SCHD, VTIP, SGOV, GLD",
  moderate:     "VTI, VEA, BND, QQQ, VNQ, SCHD",
  aggressive:   "QQQ, VTI, VGT, SOXX, VWO, ARKK",
};

export default function ProfilePage() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, clearAuth } = useAuthStore();
  const { profile, maturityScore, maturityHistory, setProfile } = useProfileStore();
  const subStore = useSubscriptionStore();
  const forceShowFlashcard = useGuestGateStore((s) => s.forceShowFlashcard);
  const { notifications } = useNotificationStore();
  const unreadCount = notifications.filter((n) => !n.read).length;
  const { theme, toggleTheme } = useThemeStore();
  const { language, setLanguage } = useLanguageStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [riskExpanded, setRiskExpanded] = useState(false);
  const [psyEditField, setPsyEditField] = useState<string | null>(null);
  const [savingPsy, setSavingPsy] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  // Both sections default collapsed — they're dense (decision log, bias
  // analysis, thesis history) and most visits to /profile don't need them
  // open; a "Ver detalles" button reveals them on demand instead.
  const [letterOpen, setLetterOpen] = useState(false);
  const [letter, setLetter] = useState<string | null>(null);
  const [letterLoading, setLetterLoading] = useState(false);
  const [letterError, setLetterError] = useState("");
  const [wrappedLockedOpen, setWrappedLockedOpen] = useState(false);
  const [wrappedNotifyRequested, setWrappedNotifyRequested] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState("");
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [referralStats, setReferralStats] = useState<{
    referred_count: number;
    reward_tier: number;
    free_1on1_sessions: number;
  } | null>(null);
  const [redeemingSession, setRedeemingSession] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [copiedProfile, setCopiedProfile] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [exportingData, setExportingData] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [insights, setInsights] = useState<{
    ready: boolean; topics?: string[]; risk_match?: boolean;
    risk_note?: string; suggestion?: string;
  } | null>(null);
  const [duoEmail, setDuoEmail] = useState("");
  const [duoSaving, setDuoSaving] = useState(false);
  const [duoError, setDuoError] = useState("");
  const [duoEditing, setDuoEditing] = useState(false);
  const [duoPartner, setDuoPartner] = useState<{
    paired: boolean;
    partner_name?: string;
    my_summary?: Record<string, any>;
    partner_summary?: Record<string, any>;
  } | null>(null);
  const [duoIncomingInvite, setDuoIncomingInvite] = useState<{
    pending: boolean;
    primary_name?: string;
  } | null>(null);
  const [duoResponding, setDuoResponding] = useState(false);

  const [voiceCalls, setVoiceCalls] = useState<{ id: string; mentor: string | null; started_at: string; duration_seconds: number }[]>([]);
  const [voiceCallsOpen, setVoiceCallsOpen] = useState(false);
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null);
  const [callDetail, setCallDetail] = useState<Record<string, { role: string; text: string }[]>>({});

  const isPremium = hasPremiumAccess(subStore);
  const remaining = msgsRemaining(subStore);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState("");
  // Diego, 2026-09-15: "¿cómo puede un usuario cancelar su suscripción?" —
  // there was previously no way at all. The Customer Portal (below) covers
  // change-plan/update-card/invoices, but Diego found the cancel button
  // buried/confusing inside Stripe's own UI — cancel/resume now has its
  // own real in-app action instead of sending the user off to find it.
  interface SubDetails {
    status: string;
    cancel_at_period_end: boolean;
    current_period_end: number | null;
    cancel_at: number | null;
    plan_interval: "month" | "year" | null;
    amount: number | null;
    currency: string | null;
  }
  const [subDetails, setSubDetails] = useState<SubDetails | null>(null);
  const [subDetailsError, setSubDetailsError] = useState(false);
  const [cancelStep, setCancelStep] = useState<"idle" | "confirm" | "working">("idle");
  const [cancelError, setCancelError] = useState("");

  async function handleManageSubscription() {
    setPortalError("");
    setPortalLoading(true);
    try {
      const res = await billing.createPortalSession();
      if (res.data?.url) {
        window.location.href = res.data.url;
      } else {
        setPortalError(t("profile.portalError"));
        setPortalLoading(false);
      }
    } catch {
      setPortalError(t("profile.portalError"));
      setPortalLoading(false);
    }
  }

  async function handleConfirmCancel() {
    setCancelError("");
    setCancelStep("working");
    try {
      const res = await billing.cancelSubscription();
      setSubDetails((prev) => prev && ({ ...prev, cancel_at_period_end: true, current_period_end: res.data?.current_period_end ?? prev.current_period_end }));
      setCancelStep("idle");
    } catch (err: any) {
      setCancelError(err?.response?.data?.detail ?? t("profile.cancelError"));
      setCancelStep("idle");
    }
  }

  async function handleResumeSubscription() {
    setCancelError("");
    setCancelStep("working");
    try {
      await billing.resumeSubscription();
      setSubDetails((prev) => prev && ({ ...prev, cancel_at_period_end: false }));
      setCancelStep("idle");
    } catch (err: any) {
      setCancelError(err?.response?.data?.detail ?? t("profile.cancelError"));
      setCancelStep("idle");
    }
  }
  const mentor = getMentorInfo(profile?.mentor);
  const riskColor = profile ? (RISK_COLOR[profile.risk_tolerance] ?? "var(--accent)") : "var(--accent)";
  const riskCat = profile ? riskCategory(profile.risk_tolerance) : "moderate";
  const maturity = maturityLabel(maturityScore, t);
  const RISK_LABEL = getRiskLabel(t);
  const QUIZ_LABELS = getQuizLabels(t);
  const LEVEL_OPTIONS = getLevelOptions(t);
  const DUO_METRIC_DEFS = getDuoMetricDefs(t);
  const riskDistributions = getRiskDistributions(t);
  const riskMetrics = getRiskMetrics(t);

  useEffect(() => {
    insightsApi.get(i18n.language).then((r) => setInsights(r.data)).catch(() => {});
    notifApi.getAll().then(() => {}).catch(() => {});
    subStore.fetchStatus().catch(() => {});
    referralApi.getCode().then((r) => setReferralCode(r.data.code ?? null)).catch(() => {});
    referralApi.getStats().then((r) => setReferralStats(r.data)).catch(() => {});
    voiceCallsApi.list().then((r) => setVoiceCalls(r.data?.calls || [])).catch(() => {});
    if (profile?.avatar_url) setAvatarUrl(profile.avatar_url);
    // Bidirectional maturity sync on every profile view
    syncApi.getAll().then((res) => {
      const serverScore: number = res.data?.maturity?.score ?? 0;
      const serverHistory = res.data?.maturity?.history ?? [];
      const { maturityScore: local, maturityHistory: localHist } = useProfileStore.getState();
      if (serverScore > local) {
        useProfileStore.setState({ maturityScore: serverScore, maturityHistory: serverHistory });
      } else if (local > serverScore) {
        syncApi.pushMaturity(local, localHist).catch(() => {});
      }
    }).catch(() => {});
  }, [isAuthenticated]);

  useEffect(() => {
    if (!subStore.duoSecondaryEmail || subStore.duoInviteStatus !== "accepted") return;
    billing.getDuoPartner().then((r) => setDuoPartner(r.data)).catch(() => {});
  }, [subStore.duoSecondaryEmail, subStore.duoInviteStatus]);

  // Real cancel/renewal date for the subscription card — only fetched for
  // an actual Stripe subscriber (manual_comp/trial-only users have nothing
  // to fetch here, per hasStripeCustomer from /billing/status).
  useEffect(() => {
    if (!isPremium || !subStore.hasStripeCustomer) return;
    billing.getSubscriptionDetails()
      .then((r) => setSubDetails(r.data))
      .catch(() => setSubDetailsError(true));
  }, [isPremium, subStore.hasStripeCustomer]);

  // Persisted "already opted in" state — so the flashcard shows "Listo — te
  // avisamos apenas esté disponible" forever once clicked, not just for the
  // modal session it was clicked in (a fresh page load used to reset it).
  useEffect(() => {
    if (!isAuthenticated) return;
    wrappedApi.getNotifyStatus().then((r) => setWrappedNotifyRequested(!!r.data?.opted_in)).catch(() => {});
  }, [isAuthenticated]);

  // Consent fix, Sep 2026 — check once per profile view whether SOMEONE
  // invited ME to their Duo plan, so it's never silently auto-paired.
  useEffect(() => {
    if (!isAuthenticated) return;
    billing.getDuoInvite().then((r) => setDuoIncomingInvite(r.data)).catch(() => {});
  }, [isAuthenticated]);

  const respondToDuoInvite = async (accept: boolean) => {
    setDuoResponding(true);
    try {
      if (accept) {
        await billing.acceptDuoInvite();
      } else {
        await billing.declineDuoInvite();
      }
      setDuoIncomingInvite({ pending: false });
      await subStore.fetchStatus();
    } catch {
      // Leave the invite visible so the user can retry.
    } finally {
      setDuoResponding(false);
    }
  };

  const toggleCallExpand = async (id: string) => {
    if (expandedCallId === id) {
      setExpandedCallId(null);
      return;
    }
    setExpandedCallId(id);
    if (!callDetail[id]) {
      try {
        const res = await voiceCallsApi.get(id);
        setCallDetail((prev) => ({ ...prev, [id]: res.data.turns || [] }));
      } catch {}
    }
  };

  const handleDeleteCall = async (id: string) => {
    setVoiceCalls((prev) => prev.filter((c) => c.id !== id));
    try {
      await voiceCallsApi.delete(id);
    } catch {}
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const base64 = (reader.result as string).split(",")[1];
      const localUrl = `data:image/jpeg;base64,${base64}`;
      setAvatarUrl(localUrl);
      setAvatarUploading(true);
      setAvatarError("");
      try {
        const res = await profileApi.uploadAvatar(base64);
        const url = res.data.avatar_url;
        setAvatarUrl(url);
        // Persist to store so sidebar and other pages see it immediately
        if (profile) setProfile({ ...profile, avatar_url: url });
      } catch {
        setAvatarError(t("profile.avatarError"));
        setAvatarUrl(profile?.avatar_url ?? null);
      }
      setAvatarUploading(false);
    };
    reader.readAsDataURL(file);
  };

  const openMentorLetter = async () => {
    if (letter) { setLetterOpen(true); return; }
    setLetterLoading(true);
    setLetterError("");
    try {
      const r = await mentorLetterApi.get();
      setLetter(r.data.letter ?? null);
      setLetterOpen(true);
    } catch {
      setLetterError(t("profile.mentorLetterError"));
    }
    setLetterLoading(false);
  };

  const handleLogout = async () => {
    if (confirm(t("profile.confirmLogout"))) {
      await clearAuth();
      router.push("/");
    }
  };

  const [savingLevel, setSavingLevel] = useState(false);
  const handleLevelChange = async (q3Key: string) => {
    if (!profile) return;
    setSavingLevel(true);
    try {
      const updated = { ...profile, quiz_answers: { ...profile.quiz_answers, q3: q3Key } };
      await profileApi.update({ quiz_answers: updated.quiz_answers });
      setProfile(updated);
    } catch {
      // Not optimistic (setProfile only runs after success) so nothing
      // corrupts, but the user got zero confirmation the change actually
      // persisted versus silently failing.
      window.alert(t("profile.saveError", "No se pudo guardar. Intenta de nuevo."));
    }
    setSavingLevel(false);
  };

  const handlePsySave = async (field: string, value: string) => {
    if (!profile) return;
    setSavingPsy(true);
    try {
      let update: Record<string, unknown> = {};
      if (field === "risk_tolerance") {
        update = { risk_tolerance: value };
      } else {
        update = { quiz_answers: { ...profile.quiz_answers, [field]: value } };
      }
      await profileApi.update(update);
      setProfile({
        ...profile,
        ...(field === "risk_tolerance" ? { risk_tolerance: value } : {}),
        quiz_answers: field !== "risk_tolerance"
          ? { ...profile.quiz_answers, [field]: value }
          : profile.quiz_answers,
      });
      setPsyEditField(null);
    } catch {
      // Not optimistic (setProfile only runs after success) so nothing
      // corrupts, but the user got zero confirmation the change actually
      // persisted versus silently failing.
      window.alert(t("profile.saveError", "No se pudo guardar. Intenta de nuevo."));
    }
    setSavingPsy(false);
  };

  const handleExportData = async () => {
    setExportingData(true);
    setExportError(null);
    try {
      const res = await authApi.exportData();
      const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `nuvos-mis-datos-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(t("profile.exportDataError", "No se pudo exportar tus datos. Intenta de nuevo."));
    }
    setExportingData(false);
  };

  const handleDeleteAccount = async () => {
    if (!confirm(t("profile.confirmDelete1"))) return;
    if (!confirm(t("profile.confirmDelete2"))) return;
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      await authApi.deleteAccount();
      await clearAuth();
      router.push("/");
    } catch {
      setDeleteError(t("profile.deleteAccountError"));
      setDeletingAccount(false);
    }
  };

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />

      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />

        {/* Sticky Header */}
        <div className="sticky top-0 z-10 px-6 py-4 flex items-center justify-between border-b shrink-0"
             style={{ background: "var(--bg)", borderColor: "var(--border)" }}>
          {/* pl-9 clears AppSidebar's floating mobile menu button (fixed
              top-1.5 left-1.5, ~34px wide) on mobile widths. */}
          <div className="pl-9 lg:pl-0">
            <p className="text-[11px] font-bold uppercase tracking-[1.1px]" style={{ color: "var(--muted)" }}>{t("profile.myAccount")}</p>
            <h1 className="text-2xl font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("profile.title")}</h1>
          </div>
          <div className="flex items-center gap-2">
            <PremiumBadge />
            <button onClick={() => setLanguage(language === "es" ? "en" : "es")}
                    className="h-9 px-3 flex items-center justify-center gap-1.5 rounded-full border text-[11px] font-bold transition-colors hover:border-[var(--accent)]"
                    style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--sub)" }}
                    aria-label={t("profile.languageToggle")}>
              <Globe className="w-3.5 h-3.5" />
              {language === "es" ? "ES" : "EN"}
            </button>
            <button onClick={toggleTheme}
                    className="w-9 h-9 flex items-center justify-center rounded-full border transition-colors hover:border-[var(--accent)]"
                    style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--sub)" }}>
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button onClick={handleLogout}
                    className="w-9 h-9 flex items-center justify-center rounded-full border transition-colors hover:border-red-500/40"
                    style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--sub)" }}>
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

      <div className="flex flex-1 overflow-hidden relative">

        {/* Main */}
        <main className="flex-1 overflow-y-auto scrollbar-thin px-4 py-6">
          <div className="max-w-2xl mx-auto space-y-7 pb-10">
            {!profile || !profile.onboarding_completed_at ? (
              <div className="flex flex-col items-center justify-center h-64 gap-4">
                <User className="w-16 h-16" style={{ color: "var(--dim)" }} />
                <p style={{ color: "var(--muted)" }}>{t("profile.noProfile")}</p>
                <button
                  onClick={() => (isGuestUser() ? forceShowFlashcard() : router.push("/onboarding/quick"))}
                  className="px-4 py-2 rounded-xl text-sm font-semibold text-white"
                  style={{ background: "var(--accent)" }}>
                  {t("profile.completeOnboarding")}
                </button>
              </div>
            ) : (
              <>
                {/* Hero card */}
                <div className="rounded-[24px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "rgba(0,185,109,0.3)", boxShadow: "0 18px 40px -22px rgba(0,185,109,0.45)" }}>
                  <div className="h-24 relative overflow-hidden" style={{ background: "linear-gradient(135deg, #0F3326 0%, #0A1C1D 55%, #080E16 100%)" }}>
                    <div aria-hidden className="absolute -top-16 -right-10 w-48 h-48 rounded-full" style={{ background: "radial-gradient(circle, rgba(0,232,135,0.22), transparent 70%)" }} />
                    <div aria-hidden className="absolute -bottom-20 -left-10 w-44 h-44 rounded-full" style={{ background: `radial-gradient(circle, ${riskColor}33, transparent 70%)` }} />
                    <BarChart className="absolute right-5 top-4 w-11 h-11 text-white opacity-20" />
                  </div>
                  <div className="flex flex-col items-center -mt-12 pb-5 px-5">
                    <label className="relative cursor-pointer group">
                      <div className="w-24 h-24 rounded-full border-[5px] flex items-center justify-center text-3xl font-black text-white overflow-hidden"
                           style={{ background: riskColor, borderColor: "var(--card)" }}>
                        {avatarUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={avatarUrl} alt="avatar" className="w-full h-full object-cover" />
                        ) : avatarUploading ? (
                          <Loader2 className="w-6 h-6 animate-spin text-white" />
                        ) : (
                          profile.name.charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="absolute bottom-0.5 right-0.5 w-8 h-8 rounded-full flex items-center justify-center border-[3px] transition-transform group-hover:scale-110"
                           style={{ background: "var(--accent)", borderColor: "var(--card)" }}>
                        <Camera className="w-3.5 h-3.5 text-white" />
                      </div>
                      <input type="file" accept="image/*" className="hidden" onChange={handleAvatarChange} disabled={avatarUploading} />
                    </label>
                    {avatarError && <p className="mt-1 text-xs" style={{ color: "#ef4444" }}>{avatarError}</p>}
                    <div className="mt-3 text-center space-y-2.5">
                      <div className="text-2xl font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{profile.name}</div>
                      <div className="flex flex-wrap justify-center gap-2">
                        <span className="inline-flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-full border"
                              style={{ background: riskColor + "1a", borderColor: riskColor + "55", color: riskColor }}>
                          <BarChart className="w-3 h-3" />
                          {RISK_LABEL[profile.risk_tolerance] ?? profile.risk_tolerance}
                        </span>
                        {mentor && (
                          <span className="text-xs font-bold px-3 py-1.5 rounded-full border"
                                style={{ background: mentor.color + "1a", borderColor: mentor.color + "55", color: mentor.color }}>
                            {mentor.name}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="border-t flex" style={{ borderColor: "var(--border)" }}>
                    <button onClick={() => router.push("/profile/edit")}
                            className="flex-1 py-3.5 text-[13px] font-semibold text-center hover:bg-white/5 transition-colors border-r"
                            style={{ color: "var(--sub)", borderColor: "var(--border)" }}>
                      {t("profile.editProfile")}
                    </button>
                    <button
                      onClick={() => {
                        const riskLabel = RISK_LABEL[profile.risk_tolerance] ?? profile.risk_tolerance;
                        const mentorLine = mentor ? t("profile.myMentorLine", { emoji: mentor.emoji, name: mentor.name }) : "";
                        const maturityLine = t("profile.maturityLine", { score: maturityScore });
                        const text = t("profile.shareText", { riskLabel, mentorLine, maturityLine });
                        if (navigator.share) {
                          navigator.share({ title: t("profile.shareTitle"), text, url: "https://nuvosai.com" }).catch(() => {});
                        } else {
                          setShareOpen((v) => !v);
                        }
                      }}
                      className="flex-1 py-3.5 text-[13px] font-semibold text-center hover:bg-white/5 transition-colors flex items-center justify-center gap-1.5"
                      style={{ color: "var(--accent-l)" }}
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      {t("profile.shareProfile")}
                    </button>
                  </div>

                  {/* Share options panel (desktop fallback) */}
                  {shareOpen && (
                    <div className="border-t px-4 py-4" style={{ borderColor: "var(--border)" }}>
                      {(() => {
                        const riskLabel = RISK_LABEL[profile.risk_tolerance] ?? profile.risk_tolerance;
                        const mentorLine = mentor ? t("profile.myMentorLine", { emoji: mentor.emoji, name: mentor.name }) : "";
                        const maturityLine = t("profile.maturityLine", { score: maturityScore });
                        const text = encodeURIComponent(t("profile.shareText", { riskLabel, mentorLine, maturityLine }));
                        const url = encodeURIComponent("https://nuvosai.com");
                        return (
                          <div className="space-y-3">
                            <p className="text-[10px] font-bold uppercase tracking-widest text-center" style={{ color: "var(--dim)" }}>{t("profile.shareOn")}</p>
                            <div className="grid grid-cols-4 gap-2">
                              {[
                                { label: "X", bg: "#000", href: `https://twitter.com/intent/tweet?text=${text}`, icon: "𝕏" },
                                { label: "WhatsApp", bg: "#25D366", href: `https://wa.me/?text=${text}`, icon: <MessageCircle className="w-5 h-5" /> },
                                { label: "LinkedIn", bg: "#0A66C2", href: `https://www.linkedin.com/sharing/share-offsite/?url=${url}&summary=${text}`, icon: "in" },
                                { label: "Telegram", bg: "#229ED9", href: `https://t.me/share/url?url=${url}&text=${text}`, icon: <Send className="w-5 h-5" /> },
                              ].map(({ label, bg, href, icon }) => (
                                <a key={label} href={href} target="_blank" rel="noopener noreferrer"
                                   className="flex flex-col items-center gap-1.5 py-3 rounded-2xl hover:opacity-80 transition-opacity"
                                   style={{ background: bg + "18", border: `1px solid ${bg}30` }}>
                                  <span className="text-lg leading-none font-black" style={{ color: bg === "#000" ? "var(--text)" : bg }}>{icon}</span>
                                  <span className="text-[9px] font-semibold" style={{ color: "var(--muted)" }}>{label}</span>
                                </a>
                              ))}
                            </div>
                            <button
                              onClick={() => {
                                const riskLabel = RISK_LABEL[profile.risk_tolerance] ?? profile.risk_tolerance;
                                const mentorLine = mentor ? t("profile.myMentorLine", { emoji: mentor.emoji, name: mentor.name }) : "";
                                const maturityLine = t("profile.maturityLine", { score: maturityScore });
                                const raw = t("profile.shareText", { riskLabel, mentorLine, maturityLine });
                                navigator.clipboard.writeText(raw);
                                setCopiedProfile(true);
                                setTimeout(() => setCopiedProfile(false), 2000);
                              }}
                              className="w-full py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors hover:opacity-80"
                              style={{ borderColor: "var(--border)", color: copiedProfile ? "#22c55e" : "var(--muted)", background: "var(--raised)" }}
                            >
                              {copiedProfile ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              {copiedProfile ? t("profile.copied") : t("profile.copyText")}
                            </button>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* AI Insights */}
                {insights?.ready && (
                  <div className="rounded-[20px] border p-5"
                       style={{ background: insights.risk_match === false ? "rgba(245,158,11,0.06)" : "var(--card)", borderColor: insights.risk_match === false ? "rgba(245,158,11,0.4)" : "rgba(34,197,94,0.4)" }}>
                    <div className="flex items-center gap-2 mb-3">
                      <span className="w-9 h-9 rounded-[11px] flex items-center justify-center" style={{ background: insights.risk_match === false ? "rgba(245,158,11,0.14)" : "rgba(34,197,94,0.14)" }}>
                        <Lightbulb className="w-[18px] h-[18px]" style={{ color: insights.risk_match === false ? "#f59e0b" : "#22c55e" }} />
                      </span>
                      <span className="text-base font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("profile.aiAnalyzed")}</span>
                    </div>
                    {insights.risk_match === false && insights.risk_note && (
                      <div className="rounded-xl p-3 mb-3 border" style={{ background: "rgba(245,158,11,0.1)", borderColor: "rgba(245,158,11,0.3)" }}>
                        <p className="text-xs font-bold mb-1" style={{ color: "#f59e0b" }}>{t("profile.behaviorDiffers")}</p>
                        <p className="text-xs leading-relaxed" style={{ color: "var(--sub)" }}>{insights.risk_note}</p>
                      </div>
                    )}
                    {insights.suggestion && (
                      <p className="text-sm leading-relaxed mb-3" style={{ color: "var(--sub)" }}>{insights.suggestion}</p>
                    )}
                    {insights.topics && insights.topics.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {insights.topics.map((topic) => (
                          <span key={topic} className="text-xs px-2.5 py-1 rounded-full border font-semibold"
                                style={{ background: "rgba(34,197,94,0.1)", borderColor: "rgba(34,197,94,0.3)", color: "#22c55e" }}>
                            {topic}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Datos personales */}
                <div>
                  <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.personalData")}</p>
                  <div className="grid grid-cols-3 gap-3">
                    {[
                      { label: t("profile.age"), value: String(getAge(profile.birth_date)), sub: t("profile.years"), color: "#3b82f6", icon: Cake },
                      { label: t("profile.income"), value: `$${Number(profile.monthly_income).toLocaleString()}`, sub: t("profile.perMonth"), color: "#22c55e", icon: Wallet },
                      { label: t("profile.contribution"), value: `$${Number(profile.monthly_contribution).toLocaleString()}`, sub: t("profile.perMonth"), color: "#00b96d", icon: PiggyBank },
                    ].map((item) => (
                      <div key={item.label} className="rounded-[18px] border p-4" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                        <div className="w-9 h-9 rounded-[11px] flex items-center justify-center mb-3" style={{ background: item.color + "18" }}>
                          <item.icon className="w-[18px] h-[18px]" style={{ color: item.color }} />
                        </div>
                        <div className="text-[22px] font-extrabold tracking-tight leading-tight truncate" style={{ color: "var(--text)" }}>{item.value}</div>
                        <div className="text-[11px] font-semibold uppercase tracking-[0.6px] mt-1" style={{ color: "var(--muted)" }}>{item.label}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Perfil de riesgo */}
                <div>
                  <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.riskProfile")}</p>
                  <button onClick={() => setRiskExpanded((v) => !v)}
                          className="w-full text-left rounded-[20px] border p-5 transition-colors hover:opacity-90"
                          style={{ background: "var(--card)", borderColor: riskColor + "55" }}>
                    <div className="flex items-start gap-3 mb-4">
                      <div className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0" style={{ background: riskColor + "18" }}>
                        <BarChart className="w-6 h-6" style={{ color: riskColor }} />
                      </div>
                      <div className="flex-1">
                        <div className="font-bold text-base" style={{ color: "var(--text)" }}>{RISK_LABEL[profile.risk_tolerance] ?? profile.risk_tolerance}</div>
                        <div className="text-xs mt-1 leading-relaxed" style={{ color: "var(--muted)" }}>
                          {riskCat === "conservative" ? t("profile.riskDescConservative")
                            : riskCat === "moderate" ? t("profile.riskDescModerate")
                            : t("profile.riskDescAggressive")}
                        </div>
                      </div>
                      {riskExpanded
                        ? <ChevronUp className="w-4 h-4 shrink-0 mt-1" style={{ color: "var(--dim)" }} />
                        : <ChevronDown className="w-4 h-4 shrink-0 mt-1" style={{ color: "var(--dim)" }} />}
                    </div>
                    <div className="flex gap-1.5 mb-1">
                      {(["conservative", "moderate", "aggressive"] as const).map((key) => (
                        <div key={key} className="flex-1 rounded-full"
                             style={{ height: key === riskCat ? 8 : 5, background: key === riskCat ? riskColor : "var(--border)" }} />
                      ))}
                    </div>
                    <div className="flex justify-between text-[11px]" style={{ color: "var(--muted)" }}>
                      <span>{t("profile.conservative")}</span><span>{t("profile.moderate")}</span><span>{t("profile.aggressive")}</span>
                    </div>
                    {riskExpanded && (
                      <div className="mt-4 pt-4 border-t space-y-3" style={{ borderColor: riskColor + "25" }}>
                        <div className="space-y-2">
                          {(riskDistributions[riskCat] ?? riskDistributions.moderate).map((item) => (
                            <div key={item.label}>
                              <div className="flex justify-between text-xs mb-1">
                                <span style={{ color: "var(--sub)" }}>{item.label}</span>
                                <span className="font-bold" style={{ color: item.color }}>{item.pct}%</span>
                              </div>
                              <div className="h-1 rounded-full" style={{ background: "var(--border)" }}>
                                <div className="h-1 rounded-full" style={{ width: `${item.pct}%`, background: item.color }} />
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="flex gap-2">
                          {(riskMetrics[riskCat] ?? riskMetrics.moderate).map((m) => (
                            <div key={m.label} className="flex-1 rounded-xl p-2 text-center" style={{ background: riskColor + "10" }}>
                              <div className="text-[9px] font-semibold mb-1" style={{ color: "var(--muted)" }}>{m.label}</div>
                              <div className="text-xs font-bold" style={{ color: riskColor }}>{m.val}</div>
                            </div>
                          ))}
                        </div>
                        <p className="text-xs" style={{ color: "var(--muted)" }}>
                          <span className="font-bold" style={{ color: "var(--sub)" }}>{t("profile.typicalETFs")}</span>
                          {riskETFs[riskCat]}
                        </p>
                      </div>
                    )}
                  </button>
                </div>

                {/* Madurez inversora */}
                <div>
                  <div className="flex items-baseline gap-2 mb-3">
                    <p className="text-[18px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("profile.investorMaturity")}</p>
                    <p className="text-[11px] italic" style={{ color: "var(--muted)" }}>{t("profile.appBehavior")}</p>
                  </div>
                  <div className="rounded-[20px] border p-5" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <div className="text-5xl font-black leading-none" style={{ color: maturity.color }}>
                          {maturityScore}<span className="text-xl font-normal ml-1" style={{ color: "var(--muted)" }}>/100</span>
                        </div>
                        <span className="inline-block mt-2 text-xs font-bold px-2.5 py-1 rounded-full border"
                              style={{ background: maturity.color + "18", borderColor: maturity.color + "40", color: maturity.color }}>
                          {maturity.label}
                        </span>
                      </div>
                      <div className="w-14 h-14 rounded-full border-2 flex items-center justify-center"
                           style={{ borderColor: maturity.color + "40", background: maturity.color + "0e" }}>
                        <BarChart className="w-7 h-7" style={{ color: maturity.color }} />
                      </div>
                    </div>
                    <div className="h-2 rounded-full mb-2 overflow-hidden" style={{ background: "var(--border)" }}>
                      <div className="h-full rounded-full transition-all" style={{ width: `${maturityScore}%`, background: maturity.color }} />
                    </div>
                    <div className="flex justify-between text-[11px]" style={{ color: "var(--muted)" }}>
                      <span>{t("profile.passive")}</span><span>{t("profile.rational")}</span><span>{t("profile.speculative")}</span>
                    </div>
                    <p className="text-xs mt-2.5 leading-relaxed" style={{ color: "var(--muted)" }}>
                      {t("profile.maturityGrowthDesc")}
                    </p>
                    {maturityHistory.length > 0 && (
                      <div className="mt-3 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
                        <p className="text-[9px] font-bold uppercase tracking-wider mb-2" style={{ color: "var(--muted)" }}>{t("profile.latestSignals")}</p>
                        {maturityHistory.slice(-5).reverse().map((ev, i) => (
                          <div key={i} className={`flex items-center gap-2 py-1.5 ${i > 0 ? "border-t" : ""}`}
                               style={{ borderColor: "var(--border)" }}>
                            <span className="text-xs font-bold px-1.5 py-0.5 rounded"
                                  style={{ background: ev.delta >= 0 ? "rgba(34,197,94,0.15)" : "rgba(239,68,68,0.15)", color: ev.delta >= 0 ? "#22c55e" : "#ef4444" }}>
                              {ev.delta >= 0 ? "+" : ""}{ev.delta}
                            </span>
                            <span className="text-xs flex-1 truncate" style={{ color: "var(--sub)" }}>
                              {ev.signals.map((s) => { const k = maturitySignalI18nKey(s); return k ? t(k) : s.replace(/_/g, " "); }).join(", ")}
                            </span>
                            <span className="text-xs font-semibold" style={{ color: "var(--muted)" }}>{ev.newScore}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Mis rendimientos anuales — Diego, 2026-12-15 */}
                <AnnualReturnsCard t={t} />

                {/* Fase 4, Incremento 11 (Investment Journal, Parte K) — Fortalezas
                    y Puntos Ciegos + Tu Bitácora (Investment Graph) + Tus tesis
                    moved out of these collapsibles into their own dedicated
                    /journal page. This is now just a discoverability link. */}
                <button
                  onClick={() => router.push("/journal")}
                  className="w-full flex items-center justify-between rounded-[20px] border p-4 transition-colors hover:border-[var(--accent)]"
                  style={{ borderColor: "var(--border)", background: "var(--card)" }}
                >
                  <div className="flex items-center gap-3.5">
                    <span className="w-11 h-11 rounded-[13px] flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.10)" }}>
                      <NotebookPen className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                    </span>
                    <div className="text-left">
                      <p className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("investmentJournal.profileLinkTitle")}</p>
                      <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("investmentJournal.profileLinkSubtitle")}</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} />
                </button>

                {/* Fase 2B (Financial Intelligence Graph) — Nuvos Vault, the
                    permanent record of saved analyses/notes/theses. Same
                    discoverability-link pattern as /journal above. */}
                <button
                  onClick={() => router.push("/vault")}
                  className="w-full flex items-center justify-between rounded-[20px] border p-4 transition-colors hover:border-[var(--accent)]"
                  style={{ borderColor: "var(--border)", background: "var(--card)" }}
                >
                  <div className="flex items-center gap-3.5">
                    <span className="w-11 h-11 rounded-[13px] flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.10)" }}>
                      <Archive className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                    </span>
                    <div className="text-left">
                      <p className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("vault.profileLinkTitle")}</p>
                      <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("vault.profileLinkSubtitle")}</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} />
                </button>

                {/* Mentor card */}
                {mentor && (
                  <div>
                    <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.yourMentor")}</p>
                    <div className="rounded-2xl border overflow-hidden" style={{ borderColor: mentor.color + "40" }}>
                      <div className="flex items-center gap-4 p-4" style={{ background: mentor.color + "0d" }}>
                        <div className="w-16 h-16 rounded-full flex items-center justify-center text-2xl font-extrabold shrink-0 border-2"
                             style={{ background: mentor.color + "22", borderColor: mentor.color + "55", color: mentor.color }}>
                          {mentor.name.charAt(0)}
                        </div>
                        <div className="flex-1">
                          <div className="font-bold text-base" style={{ color: "var(--text)" }}>{mentor.name}</div>
                          <div className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>{mentor.title}</div>
                          <span className="inline-block mt-1.5 text-[10px] font-bold px-2 py-0.5 rounded border"
                                style={{ background: mentor.color + "22", borderColor: mentor.color + "40", color: mentor.color }}>
                            {mentor.badge}
                          </span>
                        </div>
                      </div>
                      <div className="p-3 space-y-2" style={{ background: "var(--card)" }}>
                        {mentor.principles.map((p, i) => (
                          <div key={i} className="flex items-center gap-3 rounded-xl border px-3 py-2"
                               style={{ borderColor: mentor.color + "30", background: mentor.color + "08" }}>
                            <div className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: mentor.color }} />
                            <span className="text-sm" style={{ color: "var(--sub)" }}>{p}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    {/* Mentor letter */}
                    <button onClick={openMentorLetter}
                            className="w-full mt-2 flex items-center gap-3 rounded-2xl border p-4 hover:opacity-80 transition-opacity"
                            style={{ background: mentor.color + "0a", borderColor: mentor.color + "35" }}>
                      <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                           style={{ background: mentor.color + "20" }}>
                        {letterLoading
                          ? <Loader2 className="w-5 h-5 animate-spin" style={{ color: mentor.color }} />
                          : <Mail className="w-5 h-5" style={{ color: mentor.color }} />}
                      </div>
                      <div className="flex-1 text-left">
                        <div className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("profile.letterOf", { name: mentor.name.split(" ")[0] })}</div>
                        <div className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("profile.monthlyLetterDesc")}</div>
                      </div>
                      <ChevronDown className="w-4 h-4 shrink-0" style={{ color: mentor.color }} />
                    </button>
                    {letterError && <p className="mt-1 text-xs" style={{ color: "#ef4444" }}>{letterError}</p>}
                  </div>
                )}

                {/* ── Nivel de conocimiento ── */}
                {(() => {
                  const currentLevel = getUserLevel(profile);
                  const currentQ3 = profile.quiz_answers?.q3 as string | undefined;
                  return (
                    <div>
                      <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>
                        {t("profile.knowledgeLevel")}
                      </p>
                      <div className="rounded-[20px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                        <div className="px-4 pt-4 pb-3">
                          <div className="flex items-center gap-3 mb-3">
                            <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: LEVEL_COLOR[currentLevel] + "1f" }}>
                              {currentLevel === "basico" ? <BookOpen className="w-5 h-5" style={{ color: LEVEL_COLOR[currentLevel] }} />
                                : currentLevel === "intermedio" ? <TrendingUp className="w-5 h-5" style={{ color: LEVEL_COLOR[currentLevel] }} />
                                : <Zap className="w-5 h-5" style={{ color: LEVEL_COLOR[currentLevel] }} />}
                            </span>
                            <div>
                              <p className="font-bold text-sm" style={{ color: "var(--text)" }}>{getLevelLabel(t, currentLevel)}</p>
                              <p className="text-xs" style={{ color: "var(--muted)" }}>
                                {currentLevel === "basico" ? t("profile.levelDescBasic") : currentLevel === "intermedio" ? t("profile.levelDescIntermediate") : t("profile.levelDescAdvanced")}
                              </p>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            {LEVEL_OPTIONS.map(({ key, label, icon: LvIcon, desc }) => {
                              const isActive = currentQ3 === key || (!currentQ3 && key === "C");
                              const lc = LEVEL_COLOR[key === "B" ? "basico" : key === "C" ? "intermedio" : "avanzado"];
                              return (
                                <button key={key}
                                        onClick={() => handleLevelChange(key)}
                                        disabled={savingLevel}
                                        className="flex items-start gap-2.5 p-3 rounded-xl border-2 text-left transition-all hover:opacity-90 disabled:opacity-50"
                                        style={{
                                          borderColor: isActive ? lc : "var(--border)",
                                          background: isActive ? `${lc}12` : "var(--raised)",
                                        }}>
                                  <span className="w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0" style={{ background: lc + "1f" }}>
                                    <LvIcon className="w-4 h-4" style={{ color: lc }} />
                                  </span>
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold leading-tight" style={{ color: isActive ? lc : "var(--text)" }}>{label}</p>
                                    <p className="text-[11px] leading-snug mt-0.5" style={{ color: "var(--muted)" }}>{desc}</p>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                          {savingLevel && (
                            <p className="text-[10px] mt-2 text-center" style={{ color: "var(--muted)" }}>{t("profile.saving")}</p>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* Perfil psicológico */}
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <p className="text-[18px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("profile.psychProfile")}</p>
                    {savingPsy && <div className="w-3 h-3 border border-t-transparent rounded-full animate-spin" style={{ borderColor: "var(--accent-l)", borderTopColor: "transparent" }} />}
                  </div>
                  <div className="rounded-[20px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                    {[
                      { key: "q2", icon: Clock as LucideIcon, label: t("profile.investmentHorizon"), color: "#22c55e",
                        value: profile.quiz_answers?.q2 as string | undefined },
                      { key: "rt", icon: User as LucideIcon, label: t("profile.behavior"), color:
                          (profile.risk_tolerance ?? "").startsWith("conservative") ? "#3b82f6"
                          : (profile.risk_tolerance ?? "").startsWith("aggressive") || profile.risk_tolerance === "speculative" ? "#ef4444"
                          : "#f59e0b",
                        value: (profile.risk_tolerance ?? "").startsWith("conservative") ? "conservative"
                          : (profile.risk_tolerance ?? "").startsWith("aggressive") || profile.risk_tolerance === "speculative" ? "aggressive"
                          : "moderate",
                        displayOverride: (profile.risk_tolerance ?? "").startsWith("conservative") ? t("profile.conservative")
                          : (profile.risk_tolerance ?? "").startsWith("aggressive") || profile.risk_tolerance === "speculative" ? t("profile.aggressive")
                          : t("profile.moderate"),
                      },
                      { key: "q1", icon: TrendingDown as LucideIcon, label: t("profile.reactionToDrops"), color: "#ef4444",
                        value: profile.quiz_answers?.q1 as string | undefined },
                      { key: "q5", icon: Eye as LucideIcon, label: t("profile.marketFollowUp"), color: "#3b82f6",
                        value: profile.quiz_answers?.q5 as string | undefined },
                    ].map((row, idx) => {
                      const displayText = row.displayOverride ?? (row.value ? QUIZ_LABELS[row.key]?.[row.value] : null);
                      return (
                        <button key={row.key} onClick={() => setPsyEditField(row.key)}
                          className={`w-full flex items-center gap-3.5 px-4 py-4 text-left hover:opacity-80 transition-opacity${idx > 0 ? " border-t" : ""}`}
                          style={{ borderColor: "var(--border)" }}>
                          <div className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0"
                               style={{ background: row.color + "18" }}>
                            <row.icon className="w-[18px] h-[18px]" style={{ color: row.color }} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-[10.5px] font-bold uppercase tracking-wider mb-0.5" style={{ color: "var(--muted)" }}>{row.label}</div>
                            <div className="text-[15px] font-semibold truncate" style={{ color: displayText ? "var(--text)" : "var(--dim)" }}>
                              {displayText ?? t("profile.notCompleted")}
                            </div>
                          </div>
                          <span className="text-xs font-bold px-2.5 py-1 rounded-full shrink-0"
                                style={displayText
                                  ? { background: row.color + "18", color: row.color, border: `1px solid ${row.color}44` }
                                  : { background: "rgba(251,191,36,0.12)", color: "#fbbf24", border: "1px solid rgba(251,191,36,0.3)" }}>
                            {displayText ?? t("profile.complete")}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Modal edición perfil psicológico */}
                {psyEditField && (
                  <div className="fixed inset-0 z-50 flex items-end justify-center"
                       style={{ background: "rgba(0,0,0,0.6)" }}
                       onClick={() => setPsyEditField(null)}>
                    <div className="w-full max-w-lg rounded-t-3xl p-6 pb-10 space-y-3"
                         style={{ background: "var(--card)" }}
                         onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-between mb-1">
                        <p className="font-extrabold text-base" style={{ color: "var(--text)" }}>
                          {psyEditField === "q2" ? t("profile.modalTitleQ2")
                            : psyEditField === "rt" ? t("profile.modalTitleRt")
                            : psyEditField === "q1" ? t("profile.modalTitleQ1")
                            : t("profile.modalTitleQ5")}
                        </p>
                        <button onClick={() => setPsyEditField(null)} className="p-1 rounded-full hover:opacity-70">
                          <X className="w-5 h-5" style={{ color: "var(--muted)" }} />
                        </button>
                      </div>
                      <p className="text-xs mb-2" style={{ color: "var(--muted)" }}>{t("profile.tapToSave")}</p>

                      {psyEditField !== "rt" && Object.entries(QUIZ_LABELS[psyEditField] ?? {}).map(([key, text]) => {
                        const currentVal = profile.quiz_answers?.[psyEditField] as string | undefined;
                        const active = currentVal === key;
                        const color = active ? "#22c55e" : undefined;
                        return (
                          <button key={key} onClick={() => handlePsySave(psyEditField, key)} disabled={savingPsy}
                            className="w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all hover:opacity-90 disabled:opacity-50"
                            style={{ borderColor: active ? "#22c55e" : "var(--border)", background: active ? "rgba(34,197,94,0.1)" : "var(--raised)" }}>
                            <div className="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black shrink-0"
                                 style={{ background: active ? "#22c55e" : "var(--border)", color: active ? "#fff" : "var(--muted)" }}>
                              {key}
                            </div>
                            <span className="flex-1 text-sm font-semibold" style={{ color: color ?? "var(--text)" }}>{text}</span>
                            {active && <Check className="w-4 h-4 shrink-0" style={{ color: "#22c55e" }} />}
                          </button>
                        );
                      })}

                      {psyEditField === "rt" && [
                        { key: "conservative", label: t("profile.conservative"), color: "#3b82f6", desc: t("profile.riskConservativeDesc") },
                        { key: "moderate",     label: t("profile.moderate"),     color: "#f59e0b", desc: t("profile.riskModerateDesc") },
                        { key: "aggressive",   label: t("profile.aggressive"),   color: "#ef4444", desc: t("profile.riskAggressiveDesc") },
                      ].map(({ key, label, color, desc }) => {
                        const cat = (profile.risk_tolerance ?? "").startsWith("conservative") ? "conservative"
                          : (profile.risk_tolerance ?? "").startsWith("aggressive") || profile.risk_tolerance === "speculative" ? "aggressive" : "moderate";
                        const active = cat === key;
                        return (
                          <button key={key} onClick={() => handlePsySave("risk_tolerance", key)} disabled={savingPsy}
                            className="w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 text-left transition-all hover:opacity-90 disabled:opacity-50"
                            style={{ borderColor: active ? color : "var(--border)", background: active ? color + "12" : "var(--raised)" }}>
                            <div className="w-7 h-7 rounded-lg flex items-center justify-center text-xs font-black shrink-0"
                                 style={{ background: active ? color : color + "30", color: active ? "#fff" : color }}>
                              {key === "conservative" ? "C" : key === "moderate" ? "M" : "A"}
                            </div>
                            <div className="flex-1">
                              <div className="text-sm font-bold" style={{ color: active ? color : "var(--text)" }}>{label}</div>
                              <div className="text-xs" style={{ color: "var(--muted)" }}>{desc}</div>
                            </div>
                            {active && <Check className="w-4 h-4 shrink-0" style={{ color }} />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Suscripción */}
                <div>
                  <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.subscription")}</p>
                  {isPremium ? (
                    <div className="rounded-[22px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "rgba(0,212,126,0.4)" }}>
                      <div className="flex items-center gap-3 p-5 relative overflow-hidden" style={{ background: "linear-gradient(135deg, #0F3326 0%, #0A1C1D 55%, #080E16 100%)" }}>
                        <div aria-hidden className="absolute -top-16 -right-10 w-44 h-44 rounded-full" style={{ background: "radial-gradient(circle, rgba(0,232,135,0.2), transparent 70%)" }} />
                        <div className="relative w-12 h-12 rounded-[14px] flex items-center justify-center" style={{ background: "#00D47E" }}>
                          <Gem className="w-6 h-6" style={{ color: "#06120D" }} />
                        </div>
                        <div className="relative flex-1">
                          <div className="text-lg font-extrabold tracking-tight text-white">Nuvos AI Premium</div>
                          <div className="text-xs mt-0.5" style={{ color: "rgba(255,255,255,0.65)" }}>{t("profile.premiumFullAccess")}</div>
                        </div>
                        {subDetails?.cancel_at_period_end ? (
                          <div className="relative flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-bold"
                               style={{ background: "rgba(239,68,68,0.12)", borderColor: "rgba(239,68,68,0.35)", color: "#ef4444" }}>
                            <div className="w-1.5 h-1.5 rounded-full bg-red-400" />
                            {t("profile.cancelling")}
                          </div>
                        ) : (
                          <div className="relative flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-bold"
                               style={{ background: "rgba(34,197,94,0.15)", borderColor: "rgba(34,197,94,0.4)", color: "#22c55e" }}>
                            <div className="w-1.5 h-1.5 rounded-full bg-green-400" />
                            {t("profile.active")}
                          </div>
                        )}
                      </div>

                      {subDetails && (
                        <div className="px-5 pt-3.5 pb-1">
                          <p className="text-[13px]" style={{ color: subDetails.cancel_at_period_end ? "#ef4444" : "var(--muted)" }}>
                            {subDetails.cancel_at_period_end
                              ? t("profile.cancelsOn", { date: subDetails.current_period_end ? new Date(subDetails.current_period_end * 1000).toLocaleDateString() : "" })
                              : t("profile.renewsOn", { date: subDetails.current_period_end ? new Date(subDetails.current_period_end * 1000).toLocaleDateString() : "" })}
                          </p>
                        </div>
                      )}
                      {subDetailsError && (
                        <div className="px-4 pb-3 -mt-1">
                          <p className="text-xs" style={{ color: "#ef4444" }}>{t("profile.subDetailsError")}</p>
                        </div>
                      )}

                      {subStore.hasStripeCustomer && (
                        <div className="px-5 pt-3 pb-5 space-y-2">
                          {subDetails?.cancel_at_period_end ? (
                            <button
                              onClick={handleResumeSubscription}
                              disabled={cancelStep === "working"}
                              className="w-full py-2.5 rounded-xl text-xs font-bold transition-opacity disabled:opacity-60"
                              style={{ background: "#00d47e", color: "#000" }}
                            >
                              {cancelStep === "working" ? t("profile.portalOpening") : t("profile.resumeSubscription")}
                            </button>
                          ) : cancelStep === "confirm" ? (
                            <div className="rounded-xl border p-3" style={{ borderColor: "rgba(239,68,68,0.35)", background: "rgba(239,68,68,0.06)" }}>
                              <p className="text-xs mb-2.5" style={{ color: "var(--text)" }}>{t("profile.cancelConfirm")}</p>
                              <div className="flex gap-2">
                                <button
                                  onClick={handleConfirmCancel}
                                  className="flex-1 py-2 rounded-lg text-xs font-bold"
                                  style={{ background: "#ef4444", color: "#fff" }}
                                >
                                  {t("profile.cancelConfirmYes")}
                                </button>
                                <button
                                  onClick={() => setCancelStep("idle")}
                                  className="flex-1 py-2 rounded-lg text-xs font-bold border"
                                  style={{ borderColor: "var(--border)", color: "var(--text)" }}
                                >
                                  {t("profile.cancelConfirmNo")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              onClick={() => setCancelStep("confirm")}
                              className="w-full py-2.5 rounded-xl text-xs font-bold border transition-opacity"
                              style={{ background: "transparent", borderColor: "rgba(239,68,68,0.35)", color: "#ef4444" }}
                            >
                              {t("profile.cancelSubscription")}
                            </button>
                          )}
                          {cancelError && <p className="text-xs" style={{ color: "#ef4444" }}>{cancelError}</p>}

                          <button
                            onClick={handleManageSubscription}
                            disabled={portalLoading}
                            className="w-full py-2.5 rounded-xl text-xs font-bold border transition-opacity disabled:opacity-60"
                            style={{ background: "var(--raised)", borderColor: "var(--border)", color: "var(--text)" }}
                          >
                            {portalLoading ? t("profile.portalOpening") : t("profile.manageSubscription")}
                          </button>
                          {portalError && <p className="text-xs" style={{ color: "#ef4444" }}>{portalError}</p>}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-[22px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                      <div className="flex items-center gap-3 p-5">
                        <div className="w-12 h-12 rounded-[14px] flex items-center justify-center" style={{ background: "rgba(0,185,109,0.10)" }}>
                          <User className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                        </div>
                        <div className="flex-1">
                          <div className="font-bold" style={{ color: "var(--text)" }}>{t("profile.freePlan")}</div>
                          <div className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>
                            {t("profile.messagesToday", { remaining: remaining === Infinity ? FREE_MSG_LIMIT : remaining, limit: FREE_MSG_LIMIT })}
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 mx-5 rounded-full mb-4 overflow-hidden" style={{ background: "var(--border)" }}>
                        <div className="h-full rounded-full" style={{
                          width: `${Math.round(((FREE_MSG_LIMIT - (remaining === Infinity ? 0 : remaining)) / FREE_MSG_LIMIT) * 100)}%`,
                          background: remaining < 5 ? "#ef4444" : "var(--accent)",
                        }} />
                      </div>
                      <button onClick={() => setPaywallOpen(true)}
                              className="mx-5 mb-5 w-[calc(100%-2.5rem)] py-3.5 rounded-[14px] text-sm font-extrabold flex items-center justify-center gap-2 transition-all hover:opacity-90 hover:-translate-y-0.5"
                              style={{ background: "#00D47E", color: "#06120D", boxShadow: "0 10px 24px -10px rgba(0,212,126,0.7)" }}>
                        <Gem className="w-4 h-4" />
                        {t("profile.activatePremium")}
                      </button>
                    </div>
                  )}
                </div>

                {/* Uso de tu plan / uso extra (Diego, 2026-09-29) */}
                {isPremium && <UsageMeterCard />}

                {/* Incoming Duo invite — consent fix, Sep 2026. Someone else
                    invited THIS account into their Duo plan; nothing was
                    granted or shared automatically — show it explicitly and
                    require an accept/decline before anything happens. */}
                {duoIncomingInvite?.pending && (
                  <div>
                    <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.duoPlan")}</p>
                    <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ background: "var(--card)", borderColor: "rgba(245,158,11,0.4)" }}>
                      <div className="flex items-center gap-2">
                        <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: "rgba(59,130,246,0.14)" }}><Users className="w-5 h-5" style={{ color: "#3b82f6" }} /></span>
                        <div className="flex-1">
                          <p className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("profile.duoInviteReceivedTitle")}</p>
                          <p className="text-xs" style={{ color: "var(--muted)" }}>
                            {t("profile.duoInviteReceivedBody", { name: duoIncomingInvite.primary_name })}
                          </p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button
                          disabled={duoResponding}
                          onClick={() => respondToDuoInvite(false)}
                          className="flex-1 py-2.5 rounded-xl text-sm font-bold"
                          style={{ background: "var(--raised)", color: "var(--muted)", border: "1px solid var(--border)" }}
                        >
                          {t("profile.duoDecline")}
                        </button>
                        <button
                          disabled={duoResponding}
                          onClick={() => respondToDuoInvite(true)}
                          className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white"
                          style={{ background: duoResponding ? "rgba(245,158,11,0.4)" : "#f59e0b" }}
                        >
                          {duoResponding ? t("common.saving") : t("profile.duoAccept")}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Plan Dúo — secondary account management */}
                {isPremium && (subStore.duoSetupPending || subStore.duoSecondaryEmail) && (
                  <div>
                    <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.duoPlan")}</p>
                    <div className="rounded-2xl border p-4 flex flex-col gap-3" style={{ background: "var(--card)", borderColor: "rgba(59,130,246,0.4)" }}>
                      <div className="flex items-center gap-2">
                        <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: "rgba(59,130,246,0.14)" }}><Users className="w-5 h-5" style={{ color: "#3b82f6" }} /></span>
                        <div className="flex-1">
                          <p className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("profile.secondaryAccount")}</p>
                          <p className="text-xs" style={{ color: subStore.duoInviteStatus === "pending" ? "#f59e0b" : "var(--muted)" }}>
                            {subStore.duoSecondaryEmail && subStore.duoInviteStatus === "pending"
                              ? t("profile.duoAwaitingAcceptance", { email: subStore.duoSecondaryEmail })
                              : subStore.duoSecondaryEmail
                              ? t("profile.sharingWith", { email: subStore.duoSecondaryEmail })
                              : t("profile.noSecondaryYet")}
                          </p>
                        </div>
                        {subStore.duoSecondaryEmail && !duoEditing && (
                          <button
                            onClick={() => { setDuoEmail(subStore.duoSecondaryEmail ?? ""); setDuoEditing(true); setDuoError(""); }}
                            className="text-xs font-bold px-3 py-1.5 rounded-xl"
                            style={{ background: "rgba(59,130,246,0.12)", color: "#3b82f6", border: "1px solid rgba(59,130,246,0.3)" }}
                          >
                            {t("profile.edit")}
                          </button>
                        )}
                      </div>

                      {(duoEditing || !subStore.duoSecondaryEmail) && (
                        <div className="flex flex-col gap-2">
                          <input
                            type="email"
                            placeholder={t("profile.emailPlaceholder")}
                            value={duoEmail}
                            onChange={(e) => { setDuoEmail(e.target.value); setDuoError(""); }}
                            className="w-full px-3 py-2.5 rounded-xl text-sm outline-none"
                            style={{
                              background: "var(--raised)",
                              border: `1px solid ${duoEmail.includes("@") ? "rgba(59,130,246,0.5)" : "var(--border)"}`,
                              color: "var(--text)",
                            }}
                          />
                          {duoError && <p className="text-xs" style={{ color: "#f87171" }}>{duoError}</p>}
                          <div className="flex gap-2">
                            {duoEditing && (
                              <button
                                onClick={() => { setDuoEditing(false); setDuoError(""); }}
                                className="flex-1 py-2.5 rounded-xl text-sm font-bold"
                                style={{ background: "var(--raised)", color: "var(--muted)", border: "1px solid var(--border)" }}
                              >
                                {t("common.cancel")}
                              </button>
                            )}
                            <button
                              disabled={duoSaving || !duoEmail.includes("@")}
                              onClick={async () => {
                                setDuoSaving(true); setDuoError("");
                                try {
                                  await billing.duoSetup(duoEmail);
                                  await subStore.fetchStatus();
                                  setDuoEditing(false);
                                } catch (err: any) {
                                  setDuoError(err?.response?.data?.detail ?? t("profile.duoSaveError"));
                                } finally { setDuoSaving(false); }
                              }}
                              className="flex-1 py-2.5 rounded-xl text-sm font-bold text-white"
                              style={{
                                background: duoSaving || !duoEmail.includes("@") ? "rgba(59,130,246,0.2)" : "#3b82f6",
                                color: duoSaving || !duoEmail.includes("@") ? "var(--muted)" : "#fff",
                              }}
                            >
                              {duoSaving ? t("common.saving") : t("common.save")}
                            </button>
                          </div>
                        </div>
                      )}

                      {duoPartner?.paired && (
                        <div className="pt-3 mt-1 border-t" style={{ borderColor: "var(--border)" }}>
                          <p className="text-xs font-bold mb-2" style={{ color: "var(--text)" }}>
                            {t("profile.compareProgressWith", { name: duoPartner.partner_name })}
                          </p>
                          <div className="grid grid-cols-2 gap-2">
                            <p className="text-[10px] font-bold uppercase" style={{ color: "var(--muted)" }}>{t("profile.you")}</p>
                            <p className="text-[10px] font-bold uppercase" style={{ color: "var(--muted)" }}>{duoPartner.partner_name}</p>
                            {DUO_METRIC_DEFS.map((m) => {
                              const mine = duoPartner.my_summary?.[m.key];
                              const theirs = duoPartner.partner_summary?.[m.key];
                              if (mine === undefined && theirs === undefined) return null;
                              return (
                                <div key={m.key} className="contents">
                                  <div className="rounded-lg p-2" style={{ background: "var(--raised)" }}>
                                    <p className="text-[9px]" style={{ color: "var(--muted)" }}>{m.label}</p>
                                    <p className="text-xs font-black" style={{ color: "var(--text)" }}>
                                      {mine !== undefined ? m.format(mine) : "—"}
                                    </p>
                                  </div>
                                  <div className="rounded-lg p-2" style={{ background: "var(--raised)" }}>
                                    <p className="text-[9px]" style={{ color: "var(--muted)" }}>{m.label}</p>
                                    <p className="text-xs font-black" style={{ color: "var(--text)" }}>
                                      {theirs !== undefined ? m.format(theirs) : "—"}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Mis llamadas — voice call transcripts */}
                {voiceCalls.length > 0 && (
                  <div>
                    <button
                      onClick={() => setVoiceCallsOpen((v) => !v)}
                      className="w-full flex items-center justify-between mb-2"
                    >
                      <p className="text-[10px] font-bold uppercase tracking-widest ml-0.5" style={{ color: "var(--dim)" }}>
                        {t("profile.myCalls", { count: voiceCalls.length })}
                      </p>
                      {voiceCallsOpen ? <ChevronUp className="w-4 h-4" style={{ color: "var(--muted)" }} /> : <ChevronDown className="w-4 h-4" style={{ color: "var(--muted)" }} />}
                    </button>
                    {voiceCallsOpen && (
                      <div className="rounded-[20px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                        {voiceCalls.map((call, i) => {
                          const date = new Date(call.started_at);
                          const dateStr = date.toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
                          const timeStr = date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
                          const mins = Math.floor(call.duration_seconds / 60);
                          const secs = call.duration_seconds % 60;
                          const isOpen = expandedCallId === call.id;
                          return (
                            <div key={call.id} style={{ borderTop: i > 0 ? "1px solid var(--border)" : "none" }}>
                              <button
                                onClick={() => toggleCallExpand(call.id)}
                                className="w-full flex items-center gap-3 p-4 text-left"
                              >
                                <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.12)" }}>
                                  <Phone className="w-4 h-4" style={{ color: "var(--accent)" }} />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-bold" style={{ color: "var(--text)" }}>{dateStr} · {timeStr}</p>
                                  <p className="text-xs" style={{ color: "var(--muted)" }}>{mins}:{String(secs).padStart(2, "0")} min</p>
                                </div>
                                <button
                                  onClick={(e) => { e.stopPropagation(); handleDeleteCall(call.id); }}
                                  className="p-1.5 rounded-lg"
                                  style={{ color: "var(--dim)" }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                {isOpen ? <ChevronUp className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} /> : <ChevronDown className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} />}
                              </button>
                              {isOpen && (
                                <div className="px-4 pb-4 flex flex-col gap-2">
                                  {(callDetail[call.id] || []).length === 0 ? (
                                    <p className="text-xs" style={{ color: "var(--dim)" }}>{t("profile.loadingEllipsis")}</p>
                                  ) : (
                                    callDetail[call.id].map((turn, idx) => (
                                      <div
                                        key={idx}
                                        className="rounded-xl px-3 py-2 text-xs max-w-[85%]"
                                        style={{
                                          background: turn.role === "user" ? "var(--raised)" : "rgba(0,185,109,0.08)",
                                          color: "var(--text)",
                                          alignSelf: turn.role === "user" ? "flex-end" : "flex-start",
                                        }}
                                      >
                                        {turn.text}
                                      </div>
                                    ))
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Referral program */}
                <div>
                  <p className="text-[18px] font-extrabold tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("profile.referralProgram")}</p>
                  <div className="rounded-[20px] border overflow-hidden" style={{ background: "var(--card)", borderColor: "rgba(245,158,11,0.3)" }}>
                    {/* Header */}
                    <div className="p-4 border-b" style={{ borderColor: "var(--border)", background: "linear-gradient(135deg, rgba(245,158,11,0.06) 0%, rgba(251,191,36,0.04) 100%)" }}>
                      <div className="flex items-center gap-3 mb-1">
                        <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "rgba(245,158,11,0.15)" }}>
                          <Gift className="w-5 h-5" style={{ color: "#f59e0b" }} />
                        </div>
                        <div>
                          <div className="font-extrabold text-base tracking-tight" style={{ color: "var(--text)" }}>{t("profile.inviteFriends")}</div>
                          <div className="text-[13px] mt-0.5" style={{ color: "var(--muted)" }}>{t("profile.inviteFriendsDesc")}</div>
                        </div>
                      </div>
                    </div>

                    {/* Referred count */}
                    {referralStats && (
                      <div className="flex items-center justify-center gap-1.5 py-3 border-b" style={{ borderColor: "var(--border)" }}>
                        <Users className="w-3.5 h-3.5" style={{ color: "#f59e0b" }} />
                        <span className="text-xl font-black" style={{ color: "#f59e0b" }}>{referralStats.referred_count}</span>
                        <span className="text-[11px]" style={{ color: "var(--muted)" }}>{t("profile.referredFriends")}</span>
                      </div>
                    )}

                    {/* Reward ladder */}
                    <div className="p-4 space-y-2 border-b" style={{ borderColor: "var(--border)" }}>
                      {[
                        { friends: 1, reward: t("profile.referralTier1Reward"), icon: null },
                        { friends: 2, reward: t("profile.referralTier2Reward"), icon: <Video className="w-3 h-3" /> },
                        { friends: 3, reward: t("profile.referralTier3Reward"), icon: <Video className="w-3 h-3" /> },
                      ].map((tier) => {
                        const done = (referralStats?.referred_count ?? 0) >= tier.friends;
                        return (
                          <div key={tier.friends} className="flex items-center gap-2.5 rounded-xl px-3 py-2"
                               style={{ background: done ? "rgba(34,197,94,0.08)" : "var(--raised)" }}>
                            <div className="w-6 h-6 rounded-full flex items-center justify-center shrink-0"
                                 style={{ background: done ? "#22c55e" : "var(--border)" }}>
                              {done ? <Check className="w-3.5 h-3.5 text-white" /> : <Lock className="w-3 h-3" style={{ color: "var(--muted)" }} />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-xs font-bold" style={{ color: "var(--text)" }}>
                                {t("profile.referralTierN", { count: tier.friends })}
                              </div>
                              <div className="text-[11px] flex items-center gap-1" style={{ color: "var(--muted)" }}>
                                {tier.icon}{tier.reward}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Redeem earned credits */}
                    {referralStats && referralStats.free_1on1_sessions > 0 && (
                      <div className="p-4 space-y-2 border-b" style={{ borderColor: "var(--border)" }}>
                        {referralStats.free_1on1_sessions > 0 && (
                          <button
                            disabled={redeemingSession}
                            onClick={async () => {
                              setRedeemingSession(true);
                              try {
                                await referralApi.redeemSession();
                                setReferralStats((s) => s && { ...s, free_1on1_sessions: s.free_1on1_sessions - 1 });
                                router.push(`/chat?msg=${encodeURIComponent(t("profile.referralRedeemSessionMsg"))}&autosend=1`);
                              } catch {
                                setRedeemingSession(false);
                              }
                            }}
                            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold disabled:opacity-50"
                            style={{ background: "rgba(99,102,241,0.12)", border: "1px solid rgba(99,102,241,0.3)", color: "#6366f1" }}
                          >
                            {redeemingSession ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Video className="w-3.5 h-3.5" />}
                            {t("profile.referralRedeemSession", { count: referralStats.free_1on1_sessions })}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Link + copy */}
                    <div className="p-4 space-y-3">
                      <div>
                        <div className="text-[10px] font-semibold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>{t("profile.referralLink")}</div>
                        <div className="flex items-center gap-2 rounded-xl border px-3 py-2.5" style={{ background: "var(--raised)", borderColor: "var(--border)" }}>
                          <span className="flex-1 text-xs truncate font-mono" style={{ color: "var(--sub)" }}>
                            {referralCode ? `nuvosai.com/join?ref=${referralCode}` : t("profile.loadingEllipsis")}
                          </span>
                          <button
                            onClick={() => {
                              if (!referralCode) return;
                              navigator.clipboard.writeText(`https://nuvosai.com/join?ref=${referralCode}`);
                              setCopiedLink(true);
                              setTimeout(() => setCopiedLink(false), 2000);
                            }}
                            className="shrink-0 p-1.5 rounded-lg transition-colors hover:opacity-70"
                            style={{ color: copiedLink ? "#22c55e" : "var(--muted)" }}
                          >
                            {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      <button
                        onClick={() => {
                          if (!referralCode) return;
                          const text = t("profile.referralShareText", { link: `https://nuvosai.com/join?ref=${referralCode}` });
                          if (navigator.share) {
                            // The message already contains the link — passing `url` too made WhatsApp show it twice.
                            navigator.share({ title: "Nuvos AI", text }).catch(() => {});
                          } else {
                            navigator.clipboard.writeText(text);
                            setCopiedLink(true);
                            setTimeout(() => setCopiedLink(false), 2000);
                          }
                        }}
                        className="w-full py-3.5 rounded-[14px] text-sm font-extrabold flex items-center justify-center gap-2 transition-all hover:opacity-90"
                        style={{ background: "#f59e0b", color: "#1a1003" }}
                      >
                        <Gift className="w-4 h-4" />
                        {t("profile.shareInvite")}
                      </button>

                      <p className="text-[10px] text-center leading-relaxed" style={{ color: "var(--dim)" }}>
                        {t("profile.referralTerms")}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Nuvos Wrapped */}
                <button
                  onClick={() => {
                    if (isWrappedWindowOpenLocal(new Date())) {
                      router.push("/wrapped");
                    } else {
                      setWrappedLockedOpen(true);
                    }
                  }}
                  className="w-full flex items-center gap-3.5 p-4 rounded-[20px] text-left transition-all hover:-translate-y-0.5 border"
                  style={{ background: "linear-gradient(135deg, rgba(0,185,109,0.12), var(--card) 65%), var(--card)", borderColor: "rgba(0,185,109,0.3)" }}
                >
                  <div className="w-11 h-11 rounded-[13px] flex items-center justify-center shrink-0" style={{ background: "var(--accent)" }}><Sparkles className="w-5 h-5 text-white" /></div>
                  <div className="flex-1">
                    <p className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("profile.annualScoreboard", { year: new Date().getFullYear() })}</p>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{t("profile.yearAsInvestor")}</p>
                  </div>
                  <span className="text-xs font-extrabold shrink-0 px-3 py-1.5 rounded-full" style={{ color: "var(--accent-l)", background: "rgba(0,185,109,0.12)" }}>{t("profile.view")}</span>
                </button>

                {/* Nuvos Monthly Report — monthly counterpart, primary entry
                    point lives on Home; mirrored here next to Wrapped since
                    both are the same kind of "personal report" moment. */}
                <button
                  onClick={() => router.push("/monthly-report")}
                  className="w-full flex items-center gap-3.5 p-4 rounded-[20px] text-left transition-all hover:-translate-y-0.5 border"
                  style={{ background: "linear-gradient(135deg, rgba(0,185,109,0.12), var(--card) 65%), var(--card)", borderColor: "rgba(0,185,109,0.3)" }}
                >
                  <div className="w-11 h-11 rounded-[13px] flex items-center justify-center shrink-0" style={{ background: "var(--accent)" }}><Compass className="w-5 h-5 text-white" /></div>
                  <div className="flex-1">
                    <p className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("home.monthlyReport.title")}</p>
                    <p className="text-xs" style={{ color: "var(--muted)" }}>{t("home.monthlyReport.subtitle")}</p>
                  </div>
                  <span className="text-xs font-extrabold shrink-0 px-3 py-1.5 rounded-full" style={{ color: "var(--accent-l)", background: "rgba(0,185,109,0.12)" }}>{t("profile.view")}</span>
                </button>

                {/* Fase 4, Incremento 12 (Personalización, Parte L) */}
                <button onClick={() => router.push("/settings")}
                        className="w-full flex items-center justify-between rounded-[20px] border p-4 transition-colors hover:border-[var(--accent)]"
                        style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                  <div className="flex items-center gap-3.5">
                    <span className="w-11 h-11 rounded-[13px] flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.10)" }}>
                      <SlidersHorizontal className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                    </span>
                    <div className="text-left">
                      <p className="text-[15px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("settings.profileLinkTitle")}</p>
                      <p className="text-[12.5px]" style={{ color: "var(--muted)" }}>{t("settings.profileLinkSubtitle")}</p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} />
                </button>

                {/* Notificaciones y Soporte — movidos aquí desde el sidebar, ahora
                    viven dentro de Perfil; el click abre la pantalla normal. */}
                <div className="grid grid-cols-2 gap-3">
                  <button onClick={() => router.push("/notifications")}
                          className="relative flex flex-col items-start gap-3 p-4 rounded-[20px] text-left border transition-all hover:-translate-y-0.5 hover:border-[var(--accent)]"
                          style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                    {unreadCount > 0 && (
                      <span className="absolute top-3 right-3 min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center text-[10px] font-black text-white"
                            style={{ background: "#00d47e" }}>
                        {unreadCount > 9 ? "9+" : unreadCount}
                      </span>
                    )}
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#00d47e18" }}>
                      <Bell className="w-5 h-5" style={{ color: "#00d47e" }} />
                    </div>
                    <div>
                      <p className="text-sm font-black" style={{ color: "var(--text)" }}>{t("profile.marketNews")}</p>
                      <p className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("profile.notificationsSubtitle")}</p>
                    </div>
                  </button>
                  <button onClick={() => router.push("/support")}
                          className="flex flex-col items-start gap-3 p-4 rounded-[20px] text-left border transition-all hover:-translate-y-0.5 hover:border-[var(--accent)]"
                          style={{ background: "var(--card)", borderColor: "var(--border)" }}>
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#3b82f618" }}>
                      <HeadphonesIcon className="w-5 h-5" style={{ color: "#3b82f6" }} />
                    </div>
                    <div>
                      <p className="text-sm font-black" style={{ color: "var(--text)" }}>{t("common.nav.support")}</p>
                      <p className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>{t("profile.supportSubtitle")}</p>
                    </div>
                  </button>
                </div>

                {/* Legal */}
                <div className="flex justify-center gap-5 py-1">
                  <a href="/privacy" className="text-xs hover:opacity-80 transition-opacity" style={{ color: "var(--dim)" }}>{t("profile.privacyPolicy")}</a>
                  <span style={{ color: "var(--dim)" }}>·</span>
                  <a href="/terms" className="text-xs hover:opacity-80 transition-opacity" style={{ color: "var(--dim)" }}>{t("profile.termsOfUse")}</a>
                </div>

                {/* Logout */}
                <button onClick={handleLogout}
                        className="w-full py-3 rounded-2xl border flex items-center justify-center gap-2 text-sm font-semibold hover:opacity-80 transition-opacity"
                        style={{ borderColor: "rgba(239,68,68,0.35)", background: "rgba(239,68,68,0.06)", color: "#ef4444" }}>
                  <LogOut className="w-4 h-4" />
                  {t("profile.logout")}
                </button>

                {/* Export data — self-serve "portabilidad" (Privacy Policy §6) */}
                {exportError && (
                  <p className="text-xs text-center px-2" style={{ color: "#ef4444" }}>{exportError}</p>
                )}
                <button onClick={handleExportData}
                        disabled={exportingData}
                        className="w-full py-3 rounded-2xl border flex items-center justify-center gap-2 text-sm font-semibold hover:opacity-80 transition-opacity disabled:opacity-60"
                        style={{ borderColor: "var(--border)", background: "var(--raised)", color: "var(--sub)" }}>
                  {exportingData ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  {t("profile.exportData", "Descargar mis datos")}
                </button>

                {/* Account — Diego, 2026-10-20: Apple App Store review (build 36)
                    rejected for "no account deletion" even though the real,
                    working endpoint + flow existed since May — the reviewer
                    almost certainly just missed it, buried as small dim text
                    below Logout with no section heading. Now a clearly labeled
                    "Cuenta" section with a full-weight, solid-red destructive
                    button (heavier than Logout's own outline style, since this
                    is the more severe action) — same confirm flow, same real
                    DELETE /api/auth/account call, nothing behavioral changed. */}
                <p className="text-xs font-semibold uppercase tracking-wide text-center pt-2"
                   style={{ color: "var(--dim)" }}>
                  {t("profile.accountSectionTitle", "Cuenta")}
                </p>
                {deleteError && (
                  <p className="text-xs text-center px-2" style={{ color: "#ef4444" }}>{deleteError}</p>
                )}
                <button onClick={handleDeleteAccount}
                        disabled={deletingAccount}
                        className="w-full py-3 rounded-2xl flex items-center justify-center gap-2 text-sm font-semibold hover:opacity-85 transition-opacity disabled:opacity-60"
                        style={{ background: "#ef4444", color: "#fff" }}>
                  {deletingAccount ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  {deletingAccount ? t("profile.deletingAccount") : t("profile.deleteAccount")}
                </button>
              </>
            )}
          </div>
        </main>
      </div>
      </div>

      {/* Mentor letter modal */}
      {letterOpen && mentor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
             style={{ background: "rgba(0,0,0,0.7)" }}
             onClick={() => setLetterOpen(false)}>
          <div className="rounded-3xl border p-6 max-w-md w-full max-h-[80vh] flex flex-col"
               style={{ background: mentor.color + "0f", borderColor: mentor.color + "40" }}
               onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-bold tracking-wider uppercase" style={{ color: mentor.color }}>{mentor.name}</span>
              <button onClick={() => setLetterOpen(false)} style={{ color: mentor.color }}>
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto scrollbar-thin">
              <p className="text-sm leading-relaxed italic" style={{ color: "var(--text)" }}>{letter}</p>
            </div>
          </div>
        </div>
      )}

      {/* Annual ScoreBoard (Nuvos Wrapped) — "not available yet" flashcard */}
      {wrappedLockedOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6"
             style={{ background: "rgba(0,0,0,0.7)" }}
             onClick={() => setWrappedLockedOpen(false)}>
          <div className="relative w-full max-w-[380px] rounded-3xl border p-6 text-center"
               style={{ background: "linear-gradient(180deg, var(--card-2, var(--card)) 0%, var(--card) 100%)", borderColor: "#00e88740" }}
               onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setWrappedLockedOpen(false)}
              aria-label={t("profile.wrappedLocked.close")}
              className="absolute top-4 right-4 w-[30px] h-[30px] rounded-full flex items-center justify-center"
              style={{ background: "rgba(127,127,127,0.08)", border: "1px solid var(--border)", color: "var(--muted)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
            <div className="w-14 h-14 rounded-[18px] mx-auto mb-3 flex items-center justify-center" style={{ background: "var(--accent)" }}>
              <Sparkles className="w-7 h-7 text-white" />
            </div>
            <h2 className="text-lg font-black mb-2" style={{ color: "var(--text)" }}>
              {t("profile.wrappedLocked.title", { year: new Date().getFullYear() })}
            </h2>
            <p className="text-sm leading-relaxed mb-5" style={{ color: "var(--muted)" }}>
              {t("profile.wrappedLocked.body")}
            </p>
            {wrappedNotifyRequested ? (
              <p className="text-sm font-bold" style={{ color: "#00e887" }}>
                {t("profile.wrappedLocked.confirmed")}
              </p>
            ) : (
              <button
                onClick={async () => {
                  setWrappedNotifyRequested(true);
                  try { await wrappedApi.notifyMe(); } catch { /* opt-in is best-effort; button already reflects success */ }
                }}
                className="w-full flex items-center justify-center gap-2 rounded-2xl py-3 px-4 text-sm font-extrabold"
                style={{ color: "#04140c", background: "linear-gradient(100deg, #00e887, #00c87a)" }}
              >
                <Bell className="w-4 h-4" />
                {t("profile.wrappedLocked.notifyMe")}
              </button>
            )}
          </div>
        </div>
      )}

      <PaywallModal visible={paywallOpen} onClose={() => setPaywallOpen(false)} />
    </div>
  );
}
