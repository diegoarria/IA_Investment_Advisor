import React, { useMemo, useState, useEffect } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, Image, TextInput,
  StyleSheet, Alert, Modal, ActivityIndicator, Platform, Linking, Share,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import * as SecureStore from "expo-secure-store";
import * as ImagePicker from "expo-image-picker";
import { useTheme, Colors } from "../../src/lib/ThemeContext";
import { useAppStore, RISK_CONFIG, getAge, maturityLabel, maturitySignalI18nKey } from "../../src/lib/profileStore";
import { getMentorInfo } from "../../src/lib/mentorData";
import ProgressModal from "../../src/components/ProgressModal";
import TutorialModal from "../../src/components/TutorialModal";
import PaywallModal from "../../src/components/PaywallModal";
import UsageMeterCard from "../../src/components/UsageMeterCard";
import EmailImportCard from "../../src/components/EmailImportCard";
import AnnualReturnsCard from "../../src/components/AnnualReturnsCard";
import { insightsApi, mentorLetterApi, profileApi, referralApi, syncApi, billingApi, voiceCallsApi, wrappedApi } from "../../src/lib/api";
import { posthog } from "../../src/config/posthog";
import { resetOnboardingAnalytics } from "../../src/lib/onboardingAnalytics";
import { clearAllCachedDiagnostics } from "../../src/lib/radarDiagnosticCache";
import { useSubscriptionStore, hasPremiumAccess } from "../../src/lib/subscriptionStore";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { HOME_SCREEN_KEY } from "../../src/components/MobileHomeScreenPickerModal";
import { useLanguage, Language } from "../../src/lib/LanguageContext";
import { useTranslation } from "react-i18next";
import { rcLogOut } from "../../src/lib/revenuecat";
import { useDeleteAccountModal } from "../../src/lib/deleteAccountModal";

const LANGUAGE_OPTIONS: { key: Language; label: string; icon: string; color: string }[] = [
  { key: "es", label: "Español 🇪🇸", icon: "chatbubbles-outline", color: "#00d47e" },
  { key: "en", label: "English 🇺🇸", icon: "chatbubbles-outline", color: "#3b82f6" },
];

const _fmtUSD = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

// Mirrors backend/app/core/wrapped_window.py's is_wrapped_window_open — a
// local check so the card can decide instantly whether to navigate to the
// real /wrapped screen or show the "not available yet" flashcard, no extra
// round-trip. The backend still enforces the real gate (404
// wrapped_window_closed) on /api/wrapped/annual.
function isWrappedWindowOpenLocal(d: Date): boolean {
  const month = d.getMonth() + 1;
  const day = d.getDate();
  if (month === 12) return day >= 15;
  if (month === 1) return day <= 15;
  return false;
}

const START_SCREEN_ICONS = [
  { key: "home",          icon: "home-outline",          color: "#00d47e" },
  { key: "patrimonio",    icon: "wallet-outline",        color: "#3b82f6" },
  { key: "chat",          icon: "chatbubble-ellipses-outline", color: "#8b5cf6" },
  { key: "notifications", icon: "notifications-outline", color: "#ef4444" },
  { key: "academy",       icon: "school-outline",        color: "#f59e0b" },
] as const;

const MENTOR_PHOTOS: Record<string, number> = {
  "Warren Buffett": require("../../assets/images/mentors/warren_buffett.jpg"),
  "Ray Dalio":      require("../../assets/images/mentors/ray_dalio.jpg"),
  "Bill Ackman":    require("../../assets/images/mentors/bill_ackman.jpg"),
};

// NOTE: QUIZ_CATEGORIES, KL_LABEL, KL_COLOR, QUIZ_ICONS, ANSWER_COLORS were dead code (never rendered) — removed.
const RT_COLOR: Record<string, string>  = { conservative: "#3b82f6",     moderate: "#f59e0b",  aggressive: "#ef4444"  };

const RISK_LEVEL_KEYS = [
  { key: "conservative", color: "#3b82f6" },
  { key: "moderate",     color: "#f59e0b" },
  { key: "aggressive",   color: "#ef4444" },
] as const;

const GOAL_EMOJI: Record<string, string> = {
  house: "🏠", car: "🚗", passive_income: "💸",
  retirement: "👴", financial_freedom: "🦅", long_term_wealth: "🏛️",
};

// ─── Mentor Letter Card ────────────────────────────────────────────────────────

function MentorLetterCard({ mentor, colors }: { mentor: ReturnType<typeof getMentorInfo>; colors: any }) {
  const { t } = useTranslation();
  const [letter, setLetter] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [error, setError] = React.useState(false);

  const load = async () => {
    if (letter) { setOpen(true); return; }
    setLoading(true); setError(false);
    try {
      const res = await mentorLetterApi.get();
      setLetter(res.data.letter ?? null);
      setOpen(true);
    } catch { setError(true); }
    setLoading(false);
  };

  if (!mentor) return null;
  const mc = mentor.color;

  return (
    <>
      <TouchableOpacity
        style={{ borderRadius: 16, borderWidth: 1, padding: 16, flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: mc + "0a", borderColor: mc + "35" }}
        onPress={load}
        activeOpacity={0.75}
      >
        <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: mc + "20", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="mail-outline" size={20} color={mc} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.text, fontSize: 14, fontFamily: "DMSans_700Bold" }}>{t("profile.mentor.letterTitle", { name: mentor.name.split(" ")[0] })}</Text>
          <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 2 }}>{t("profile.mentor.letterSubtitle")}</Text>
        </View>
        {loading
          ? <ActivityIndicator size="small" color={mc} />
          : <Ionicons name="chevron-forward" size={16} color={mc} />}
      </TouchableOpacity>

      {error && <Text style={{ color: "#ef4444", fontSize: 11, textAlign: "center", marginTop: 4 }}>{t("profile.mentor.letterError")}</Text>}

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.7)", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <View style={{ backgroundColor: mc + "0f", borderColor: mc + "40", borderWidth: 1, borderRadius: 24, padding: 24, width: "100%", gap: 16 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ color: mc, fontSize: 13, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.5 }}>{mentor.name.toUpperCase()}</Text>
              <TouchableOpacity onPress={() => setOpen(false)}>
                <Ionicons name="close" size={20} color={mc} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 400 }} showsVerticalScrollIndicator={false}>
              <Text style={{ color: colors.text, fontSize: 15, lineHeight: 24, fontStyle: "italic" }}>
                {letter}
              </Text>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

// ─── Profile Screen ────────────────────────────────────────────────────────────

export default function ProfileScreen() {
  const { colors } = useTheme();
  const s = useMemo(() => makeStyles(colors), [colors]);
  const profile = useAppStore((state) => state.profile);
  const maturityScore = useAppStore((state) => state.maturityScore);
  const maturityHistory = useAppStore((state) => state.maturityHistory);
  const logout = useAppStore((state) => state.logout);

  const setProfile = useAppStore((s) => s.setProfile);
  const setAvatarUri = useAppStore((s) => s.setAvatarUri);

  const [progressOpen, setProgressOpen] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  // Both sections default collapsed — they're dense (decision log, bias
  // analysis, thesis history) and most visits to Profile don't need them
  // open; a "Ver detalles" button reveals them on demand instead.
  const [startScreenPickerOpen, setStartScreenPickerOpen] = useState(false);
  const [startScreen, setStartScreenState] = useState<string>("home");
  const [languagePickerOpen, setLanguagePickerOpen] = useState(false);
  const { language, setLanguage } = useLanguage();
  const { t } = useTranslation();

  const DUO_METRIC_DEFS: { key: string; label: string; format: (v: any) => string }[] = [
    { key: "current_patrimonio", label: t("profile.duo.metrics.current_patrimonio"), format: (v) => _fmtUSD(v) },
    { key: "cumulative_return_pct", label: t("profile.duo.metrics.cumulative_return_pct"), format: (v) => `${v >= 0 ? "+" : ""}${v}%` },
    { key: "capital_invested", label: t("profile.duo.metrics.capital_invested"), format: (v) => _fmtUSD(v) },
    { key: "total_operations", label: t("profile.duo.metrics.total_operations"), format: (v) => `${v}` },
    { key: "consecutive_months_contributing", label: t("profile.duo.metrics.consecutive_months_contributing"), format: (v) => `${v}` },
    { key: "days_since_first_investment", label: t("profile.duo.metrics.days_since_first_investment"), format: (v) => `${v} ${t("profile.duo.metrics.daysSuffix")}` },
  ];

  const START_SCREEN_OPTIONS = START_SCREEN_ICONS.map((o) => ({ ...o, label: t(`profile.startScreen.options.${o.key}`) }));

  const QUIZ_LABELS: Record<string, Record<string, string>> = {
    q1: t("profile.psych.quizLabels.q1", { returnObjects: true }) as Record<string, string>,
    q2: t("profile.psych.quizLabels.q2", { returnObjects: true }) as Record<string, string>,
    q5: t("profile.psych.quizLabels.q5", { returnObjects: true }) as Record<string, string>,
  };
  const RT_LABEL: Record<string, string> = {
    conservative: t("common.risk.conservative"),
    moderate: t("common.risk.moderate"),
    aggressive: t("common.risk.aggressive"),
  };
  const RISK_LEVELS = RISK_LEVEL_KEYS.map((r) => ({ ...r, label: t(`common.risk.${r.key}`) }));
  const GOAL_MAP: Record<string, { label: string; emoji: string }> = Object.fromEntries(
    Object.keys(GOAL_EMOJI).map((key) => [key, { label: t(`common.goals.${key}`), emoji: GOAL_EMOJI[key] }])
  );

  useEffect(() => {
    AsyncStorage.getItem(HOME_SCREEN_KEY).then((v) => { if (v) setStartScreenState(v); });
  }, []);

  const [insights, setInsights] = useState<{ ready: boolean; topics?: string[]; risk_behavior?: string; risk_match?: boolean; risk_note?: string; suggestion?: string; interests?: string[] } | null>(null);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [referralStats, setReferralStats] = useState<{
    referred_count: number;
    reward_tier: number;
    free_1on1_sessions: number;
  } | null>(null);
  const [redeemingSession, setRedeemingSession] = useState(false);
  const subStore = useSubscriptionStore();
  const isPremium = hasPremiumAccess(subStore);

  useEffect(() => {
    insightsApi.get().then((r) => setInsights(r.data)).catch(() => {});
    referralApi.getCode().then((r) => setReferralCode(r.data.code ?? null)).catch(() => {});
    referralApi.getStats().then((r) => setReferralStats(r.data)).catch(() => {});
    billingApi.getStatus().then((res: any) => {
      setDuoPending(!!res?.data?.duo_setup_pending);
      setDuoSecondaryEmail(res?.data?.duo_secondary_email ?? null);
      setDuoInput(res?.data?.duo_secondary_email ?? "");
      setDuoInviteStatus(res?.data?.duo_invite_status ?? null);
    }).catch(() => {});
    // Consent fix, Sep 2026 — did someone ELSE invite me into their Duo
    // plan? Never auto-granted; shown explicitly with accept/decline.
    billingApi.getDuoInvite().then((r: any) => setDuoIncomingInvite(r.data)).catch(() => {});
    // Sync full profile from server to keep birth_date and other fields up to date
    profileApi.get().then((r: any) => {
      const current = useAppStore.getState().profile;
      if (current && r.data) {
        useAppStore.getState().setProfile({ ...current, ...r.data, avatarUri: current.avatarUri });
      }
    }).catch(() => {});
    // Bidirectional maturity sync on every profile view
    syncApi.getAll().then((res: any) => {
      const serverScore: number = res.data?.maturity?.score ?? 0;
      const serverHistory = res.data?.maturity?.history ?? [];
      const { maturityScore: local, maturityHistory: localHist } = useAppStore.getState();
      if (serverScore > local) {
        useAppStore.setState({ maturityScore: serverScore, maturityHistory: serverHistory });
      } else if (local > serverScore) {
        syncApi.pushMaturity(local, localHist).catch(() => {});
      }
    }).catch(() => {});
  }, []);

  const [avatarUploading, setAvatarUploading] = useState(false);

  const pickPhoto = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert(t("profile.photoPermissionTitle"), t("profile.photoPermissionMsg"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.5,
      base64: true,
    });
    if (result.canceled || !result.assets[0].base64) return;
    const localUri = `data:image/jpeg;base64,${result.assets[0].base64}`;
    setAvatarUri(localUri);
    setAvatarUploading(true);
    try {
      const res = await profileApi.uploadAvatar(result.assets[0].base64);
      setAvatarUri(res.data.avatar_url);
    } catch {
    } finally {
      setAvatarUploading(false);
    }
  };

  const removePhoto = () => {
    Alert.alert(t("profile.removePhotoTitle"), t("profile.removePhotoMsg"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.delete"), style: "destructive",
        onPress: async () => {
          setAvatarUri(null);
          try { await profileApi.deleteAvatar(); } catch {}
        },
      },
    ]);
  };

  const [riskExpanded, setRiskExpanded] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [tutorialFromProfile, setTutorialFromProfile] = useState(false);
  const [savingLevel, setSavingLevel] = useState(false);
  const [psyEditField, setPsyEditField] = useState<string | null>(null);
  const [wrappedLockedOpen, setWrappedLockedOpen] = useState(false);
  const [wrappedNotifyRequested, setWrappedNotifyRequested] = useState(false);
  const [savingPsy, setSavingPsy] = useState(false);
  const [duoSecondaryEmail, setDuoSecondaryEmail] = useState<string | null>(null);
  const [duoPending, setDuoPending] = useState(false);
  const [duoInput, setDuoInput] = useState("");
  const [duoSaving, setDuoSaving] = useState(false);
  const [duoError, setDuoError] = useState("");
  const [duoEditing, setDuoEditing] = useState(false);
  const [duoInviteStatus, setDuoInviteStatus] = useState<"pending" | "accepted" | null>(null);
  const [duoIncomingInvite, setDuoIncomingInvite] = useState<{ pending: boolean; primary_name?: string } | null>(null);
  const [duoResponding, setDuoResponding] = useState(false);
  const [duoPartner, setDuoPartner] = useState<{
    paired: boolean;
    partner_name?: string;
    my_summary?: Record<string, any>;
    partner_summary?: Record<string, any>;
  } | null>(null);

  useEffect(() => {
    if (!duoSecondaryEmail || duoInviteStatus !== "accepted") return;
    billingApi.getDuoPartner().then((r: any) => setDuoPartner(r.data)).catch(() => {});
  }, [duoSecondaryEmail, duoInviteStatus]);

  // Persisted "already opted in" state — so the flashcard shows "Listo — te
  // avisamos apenas esté disponible" forever once tapped, not just for the
  // modal session it was tapped in (a fresh app open used to reset it).
  useEffect(() => {
    wrappedApi.getNotifyStatus().then((r: any) => setWrappedNotifyRequested(!!r.data?.opted_in)).catch(() => {});
  }, []);

  const respondToDuoInvite = async (accept: boolean) => {
    setDuoResponding(true);
    try {
      if (accept) {
        await billingApi.acceptDuoInvite();
      } else {
        await billingApi.declineDuoInvite();
      }
      setDuoIncomingInvite({ pending: false });
      const res: any = await billingApi.getStatus();
      setDuoPending(!!res?.data?.duo_setup_pending);
      setDuoSecondaryEmail(res?.data?.duo_secondary_email ?? null);
      setDuoInviteStatus(res?.data?.duo_invite_status ?? null);
    } catch {
      // Leave the invite visible so the user can retry.
    } finally {
      setDuoResponding(false);
    }
  };

  const [voiceCalls, setVoiceCalls] = useState<{ id: string; mentor: string | null; started_at: string; duration_seconds: number }[]>([]);
  const [voiceCallsOpen, setVoiceCallsOpen] = useState(false);
  const [expandedCallId, setExpandedCallId] = useState<string | null>(null);
  const [callDetail, setCallDetail] = useState<Record<string, { role: string; text: string }[]>>({});

  useEffect(() => {
    voiceCallsApi.list().then((r: any) => setVoiceCalls(r.data?.calls || [])).catch(() => {});
  }, []);

  const toggleCallExpand = async (id: string) => {
    if (expandedCallId === id) { setExpandedCallId(null); return; }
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
    try { await voiceCallsApi.delete(id); } catch {}
  };

if (!profile) {
    return (
      <SafeAreaView style={s.container} edges={["left", "right"]}>
        <View style={s.empty}>
          <Ionicons name="person-circle-outline" size={60} color={colors.textDim} />
          <Text style={[s.emptyText, { color: colors.textMuted }]}>{t("profile.noProfile")}</Text>
        </View>
      </SafeAreaView>
    );
  }

  const riskCfg = RISK_CONFIG[profile.risk_tolerance];
  const age = getAge(profile.birth_date ?? "");
  const mentor = getMentorInfo(profile.mentor);
  const maturity = maturityLabel(maturityScore, t);
  const quizKeys = ["q1", "q2", "q3", "q4", "q5"] as const;

  const handleLogout = () => {
    Alert.alert(t("profile.logoutConfirmTitle"), t("profile.logoutConfirmMsg"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("common.logout"), style: "destructive", onPress: async () => {
          posthog.reset();
          resetOnboardingAnalytics();
          // Fase 13 P0 (seguridad multiusuario, 2026-12-14): see
          // Sidebar.tsx's own handleLogout for the full reasoning —
          // same third logout path, same fix.
          clearAllCachedDiagnostics();
          logout();
          // Awaited before navigating: app/index.tsx's cold-boot effect
          // reads access_token the instant AuthScreen mounts, and these are
          // independent keychain calls with no ordering guarantee against
          // router.replace — if the read won the race, "Cerrar sesión"
          // could silently route the user right back into the app.
          await Promise.all([
            SecureStore.deleteItemAsync("access_token").catch(() => {}),
            SecureStore.deleteItemAsync("refresh_token").catch(() => {}),
            SecureStore.deleteItemAsync("user_id").catch(() => {}),
          ]);
          router.replace("/");
          rcLogOut().catch(() => {});
        },
      },
    ]);
  };

  const handleLevelChange = async (q3Key: string) => {
    if (!profile) return;
    setSavingLevel(true);
    try {
      const updated = { ...profile, quiz_answers: { ...profile.quiz_answers, q3: q3Key as import("../../src/lib/profileStore").QuizAnswer } };
      await profileApi.update({ quiz_answers: updated.quiz_answers });
      setProfile(updated);
    } catch {}
    setSavingLevel(false);
  };

  const handlePsySave = async (field: string, value: string) => {
    if (!profile) return;
    setSavingPsy(true);
    try {
      let update: Record<string, unknown> = {};
      if (field === "risk_tolerance") {
        update = { risk_tolerance: value };
      } else if (field === "investment_goal") {
        update = { investment_goal: value };
      } else {
        update = { quiz_answers: { ...profile.quiz_answers, [field]: value } };
      }
      await profileApi.update(update);
      setProfile({
        ...profile,
        ...(field === "risk_tolerance" ? { risk_tolerance: value as import("../../src/lib/profileStore").RiskTolerance } : {}),
        ...(field === "investment_goal" ? { investment_goal: value } : {}),
        quiz_answers: field !== "risk_tolerance" && field !== "investment_goal"
          ? { ...profile.quiz_answers, [field]: value as import("../../src/lib/profileStore").QuizAnswer }
          : profile.quiz_answers,
      });
      setPsyEditField(null);
    } catch {
      Alert.alert(t("common.error"), t("profile.genericSaveError"));
    }
    setSavingPsy(false);
  };

  // Apple rejection (Guideline 5.1.1(v), 2026-11-14): replaced the old
  // nested-Alert.alert confirmation with a single shared modal (see
  // DeleteAccountModal.tsx, mounted globally in app/_layout.tsx) that
  // requires typing a confirm word — also reachable from Sidebar now, so
  // the reviewer can't miss it from either entry point.
  const handleDeleteAccount = () => useDeleteAccountModal.getState().open();

  // ── Derived goal info ────────────────────────────────────────────────────────
  const goalKey   = profile.investment_goal ?? null;
  const goalInfo  = goalKey ? (GOAL_MAP[goalKey] ?? { label: goalKey, emoji: "🎯" }) : null;
  const goalAmount = profile.investment_goal_amount ? Number(profile.investment_goal_amount) : 0;
  const horizonYrs = profile.investment_horizon ? parseInt(profile.investment_horizon) : 0;

  return (
    <SafeAreaView style={s.container} edges={["left", "right"]}>
      {/* No "bottom" edge: the tab bar already sits in the bottom safe area —
          it used to add a blank strip right above it (Diego, 2026-09-27). */}

      {/* ── HEADER ── */}
      <View style={[s.header, { borderBottomColor: colors.border }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[s.headerGreet, { color: colors.textMuted }]}>{t("profile.header")}</Text>
          <Text style={[s.headerName, { color: colors.text }]} numberOfLines={1}>{profile.name}</Text>
        </View>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <TouchableOpacity
            style={[s.iconBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => router.push("/vault" as any)}
          >
            <Ionicons name="archive-outline" size={17} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[s.iconBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => router.push("/library")}
          >
            <Ionicons name="library-outline" size={17} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[s.iconBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => router.push("/profile/financial")}
          >
            <Ionicons name="wallet-outline" size={17} color={colors.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[s.iconBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
            onPress={() => router.push("/profile/edit")}
          >
            <Ionicons name="pencil-outline" size={17} color={colors.text} />
          </TouchableOpacity>

        </View>
      </View>

      <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}>

        {/* ── HERO CARD ── */}
        <View style={[s.heroCard, { borderColor: colors.accent + "40" }]}>
          {/* Colored band with decorative icon */}
          <View style={s.heroBand}>
            <LinearGradient
              colors={["#0F3326", "#0A1C1D", "#080E16"]}
              locations={[0, 0.55, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
            <View pointerEvents="none" style={{ position: "absolute", top: -70, right: -50, width: 180, height: 180, borderRadius: 90, backgroundColor: "rgba(0,232,135,0.16)" }} />
            <View pointerEvents="none" style={{ position: "absolute", bottom: -80, left: -40, width: 160, height: 160, borderRadius: 80, backgroundColor: riskCfg.color + "22" }} />
            <View style={{ position: "absolute", right: 18, top: 16, opacity: 0.22 }}>
              <Ionicons name={riskCfg.icon} size={44} color="#fff" />
            </View>
          </View>

          {/* Avatar centered on band edge */}
          <View style={s.heroAvatarRow}>
            <View style={[s.heroRing, { borderColor: colors.card }]}>
              {avatarUploading ? (
                <View style={[s.heroAvatar, { backgroundColor: riskCfg.color, alignItems: "center", justifyContent: "center" }]}>
                  <ActivityIndicator color="white" size="small" />
                </View>
              ) : profile.avatarUri ? (
                <Image source={{ uri: profile.avatarUri }} style={s.heroAvatar} />
              ) : (
                <View style={[s.heroAvatar, { backgroundColor: riskCfg.color }]}>
                  <Text style={s.heroAvatarLetter}>{profile.name.charAt(0).toUpperCase()}</Text>
                </View>
              )}
              <TouchableOpacity
                style={[s.cameraBtn, { backgroundColor: colors.accent, borderColor: colors.card }]}
                onPress={pickPhoto}
                disabled={avatarUploading}
              >
                <Ionicons name="camera" size={12} color="#fff" />
              </TouchableOpacity>
            </View>
          </View>

          {/* Name + tags */}
          <View style={s.heroBody}>
            <Text style={[s.heroName, { color: colors.text }]}>{profile.name}</Text>
            <View style={s.heroTags}>
              <View style={[s.heroTag, { backgroundColor: riskCfg.color + "18", borderColor: riskCfg.color + "45" }]}>
                <Ionicons name={riskCfg.icon} size={10} color={riskCfg.color} />
                <Text style={[s.heroTagText, { color: riskCfg.color }]}>{riskCfg.label}</Text>
              </View>
              {mentor && (
                <View style={[s.heroTag, { backgroundColor: mentor.color + "18", borderColor: mentor.color + "45" }]}>
                  <Text style={[s.heroTagText, { color: mentor.color }]}>{mentor.name}</Text>
                </View>
              )}
              {profile.avatarUri && !avatarUploading && (
                <TouchableOpacity
                  style={[s.heroTag, { borderColor: "#ef444432", backgroundColor: "#ef44440a" }]}
                  onPress={removePhoto}
                >
                  <Ionicons name="trash-outline" size={10} color="#ef4444" />
                  <Text style={[s.heroTagText, { color: "#ef4444" }]}>{t("profile.removePhoto")}</Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Stats row: age | income | contribution */}
            <View style={[s.heroStats, { backgroundColor: colors.bg, borderColor: colors.border }]}>
              <View style={s.heroStat}>
                <Text style={[s.heroStatVal, { color: colors.text }]}>{age || "—"}</Text>
                <Text style={[s.heroStatLabel, { color: colors.textMuted }]}>{t("profile.yearsUnit")}</Text>
              </View>
              <View style={[s.heroDivider, { backgroundColor: colors.border }]} />
              <View style={s.heroStat}>
                <Text style={[s.heroStatVal, { color: colors.text }]} adjustsFontSizeToFit numberOfLines={1}>
                  ${Number(profile.monthly_income ?? 0).toLocaleString()}
                </Text>
                <Text style={[s.heroStatLabel, { color: colors.textMuted }]}>{t("profile.incomePerMonth")}</Text>
              </View>
              <View style={[s.heroDivider, { backgroundColor: colors.border }]} />
              <View style={s.heroStat}>
                <Text style={[s.heroStatVal, { color: colors.accentLight }]}>
                  ${Number(profile.monthly_contribution ?? 0).toLocaleString()}
                </Text>
                <Text style={[s.heroStatLabel, { color: colors.textMuted }]}>{t("profile.contributionPerMonth")}</Text>
              </View>
            </View>
          </View>
        </View>


{/* ── META FINANCIERA ── */}
        {goalInfo && (
          <View style={s.metaCard}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
              <View style={s.metaIconBox}>
                <Ionicons name="flag" size={22} color="#fff" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.metaCaption}>{t("profile.goal.sectionLabel")}</Text>
                <Text style={s.metaLabel}>{goalInfo.label}</Text>
                {goalAmount > 0 && (
                  <Text style={[s.metaAmount, { color: colors.text }]}>
                    ${goalAmount.toLocaleString("en-US")} USD
                  </Text>
                )}
              </View>
              {horizonYrs > 0 && (
                <View style={s.metaHorizonBadge}>
                  <Text style={s.metaHorizonVal}>{horizonYrs}</Text>
                  <Text style={s.metaHorizonUnit}>{t("profile.yearsUnit")}</Text>
                </View>
              )}
            </View>
          </View>
        )}

        {/* ── AI INSIGHTS ── */}
        {insights?.ready && (
          <View style={[s.insightCard, {
            borderColor: insights.risk_match === false ? "#f59e0b45" : "#22c55e32",
            backgroundColor: insights.risk_match === false ? "#f59e0b07" : "#22c55e06",
          }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <View style={[s.insightIcon, { backgroundColor: insights.risk_match === false ? "#f59e0b18" : "#22c55e18" }]}>
                <Ionicons name="bulb-outline" size={20} color={insights.risk_match === false ? "#f59e0b" : "#22c55e"} />
              </View>
              <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.insights.title")}</Text>
            </View>
            {insights.risk_match === false && insights.risk_note && (
              <View style={{ backgroundColor: "#f59e0b10", borderRadius: 12, padding: 10, marginBottom: 10, borderWidth: 1, borderColor: "#f59e0b28" }}>
                <Text style={{ color: "#f59e0b", fontSize: 12, fontFamily: "DMSans_700Bold", marginBottom: 3 }}>{t("profile.insights.mismatch")}</Text>
                <Text style={{ color: colors.textSub, fontSize: 12, lineHeight: 18 }}>{insights.risk_note}</Text>
              </View>
            )}
            {insights.suggestion && (
              <Text style={{ color: colors.textSub, fontSize: 13, lineHeight: 20, marginBottom: 10 }}>{insights.suggestion}</Text>
            )}
            {insights.topics && insights.topics.length > 0 && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {insights.topics.map((topic) => (
                  <View key={topic} style={{ backgroundColor: "#22c55e10", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "#22c55e28" }}>
                    <Text style={{ color: "#22c55e", fontSize: 11, fontFamily: "DMSans_600SemiBold" }}>{topic}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {/* ── PERFIL DE RIESGO ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.risk.sectionTitle")}</Text>
          </View>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => setRiskExpanded((v) => !v)}
            style={[s.riskCard, { backgroundColor: colors.card, borderColor: riskCfg.color + "40" }]}
          >
            <View style={s.riskTopRow}>
              <View style={[s.riskIconBox, { backgroundColor: riskCfg.color + "18" }]}>
                <Ionicons name={riskCfg.icon} size={26} color={riskCfg.color} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[s.riskLabel, { color: colors.text }]}>{riskCfg.label}</Text>
                <Text style={[s.riskDesc, { color: colors.textMuted }]}>
                  {t(`profile.risk.desc.${profile.risk_tolerance}`)}
                </Text>
              </View>
              <Ionicons name={riskExpanded ? "chevron-up" : "chevron-down"} size={16} color={colors.textDim} />
            </View>

            <View style={s.riskSegments}>
              {RISK_LEVELS.map((level) => {
                const isActive = level.key === profile.risk_tolerance;
                return (
                  <View key={level.key} style={[s.riskSegment, {
                    backgroundColor: isActive ? level.color : colors.border,
                    height: isActive ? 8 : 4,
                    shadowColor: isActive ? level.color : "transparent",
                    shadowOpacity: 0.45, shadowRadius: 6,
                  }]} />
                );
              })}
            </View>
            <View style={s.riskSegmentLabels}>
              {RISK_LEVELS.map((level) => {
                const isActive = level.key === profile.risk_tolerance;
                return (
                  <Text key={level.key} style={[s.riskSegmentLabel, {
                    color: isActive ? level.color : colors.textDim,
                    fontFamily: isActive ? "DMSans_700Bold" : "DMSans_400Regular",
                  }]}>
                    {level.label}
                  </Text>
                );
              })}
            </View>

            {riskExpanded && (
              <View style={{ marginTop: 16, gap: 10, borderTopWidth: 1, borderTopColor: riskCfg.color + "20", paddingTop: 16 }}>
                <View style={{ gap: 7 }}>
                  {(profile.risk_tolerance === "conservative"
                    ? [{ label: t("profile.risk.allocations.conservative.0.label"), pct: 60, color: "#3b82f6" }, { label: t("profile.risk.allocations.conservative.1.label"), pct: 30, color: "#22c55e" }, { label: t("profile.risk.allocations.conservative.2.label"), pct: 10, color: "#f59e0b" }]
                    : profile.risk_tolerance === "moderate"
                    ? [{ label: t("profile.risk.allocations.moderate.0.label"), pct: 60, color: "#22c55e" }, { label: t("profile.risk.allocations.moderate.1.label"), pct: 30, color: "#3b82f6" }, { label: t("profile.risk.allocations.moderate.2.label"), pct: 10, color: "#a855f7" }]
                    : [{ label: t("profile.risk.allocations.aggressive.0.label"), pct: 75, color: "#22c55e" }, { label: t("profile.risk.allocations.aggressive.1.label"), pct: 15, color: "#f59e0b" }, { label: t("profile.risk.allocations.aggressive.2.label"), pct: 10, color: "#3b82f6" }]
                  ).map((item) => (
                    <View key={item.label}>
                      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 3 }}>
                        <Text style={{ color: colors.textSub, fontSize: 11 }}>{item.label}</Text>
                        <Text style={{ color: item.color, fontSize: 11, fontFamily: "DMSans_700Bold" }}>{item.pct}%</Text>
                      </View>
                      <View style={{ height: 4, backgroundColor: colors.border, borderRadius: 2 }}>
                        <View style={{ width: `${item.pct}%` as any, height: 4, backgroundColor: item.color, borderRadius: 2 }} />
                      </View>
                    </View>
                  ))}
                </View>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {[
                    { label: t("profile.risk.metricsLabels.volatility"), val: t(`profile.risk.metrics.${profile.risk_tolerance}.volatility`) },
                    { label: t("profile.risk.metricsLabels.expectedReturn"), val: t(`profile.risk.metrics.${profile.risk_tolerance}.expectedReturn`) },
                    { label: t("profile.risk.metricsLabels.idealHorizon"), val: t(`profile.risk.metrics.${profile.risk_tolerance}.idealHorizon`) },
                  ].map((item) => (
                    <View key={item.label} style={{ flex: 1, backgroundColor: riskCfg.color + "0e", borderRadius: 10, padding: 8, alignItems: "center" }}>
                      <Text style={{ color: colors.textMuted, fontSize: 9, fontFamily: "DMSans_600SemiBold", textAlign: "center" }}>{item.label}</Text>
                      <Text style={{ color: riskCfg.color, fontSize: 12, fontFamily: "DMSans_800ExtraBold", marginTop: 2, textAlign: "center" }}>{item.val}</Text>
                    </View>
                  ))}
                </View>
                <Text style={{ color: colors.textMuted, fontSize: 10 }}>
                  <Text style={{ fontFamily: "DMSans_700Bold", color: colors.textSub }}>{t("profile.risk.etfsLabel")}</Text>
                  {profile.risk_tolerance === "conservative"
                    ? "BND, AGG, SCHD, VTIP, SGOV, GLD"
                    : profile.risk_tolerance === "moderate"
                    ? "VTI, VEA, BND, QQQ, VNQ, SCHD"
                    : "QQQ, VTI, VGT, SOXX, VWO, ARKK"}
                </Text>
              </View>
            )}
          </TouchableOpacity>
        </View>

        {/* ── MADUREZ INVERSORA ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.maturity.sectionTitle")}</Text>
            <TouchableOpacity onPress={() => setProgressOpen(true)}>
              <Text style={[s.sectionLink, { color: colors.accentLight }]}>{t("profile.maturity.viewHistory")}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => setProgressOpen(true)}
            style={[s.maturityCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <View style={s.maturityRow}>
              <View style={[s.maturityCircle, { borderColor: maturity.color + "40", backgroundColor: maturity.color + "0e" }]}>
                <Ionicons name="analytics-outline" size={26} color={maturity.color} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "baseline", gap: 3 }}>
                  <Text style={[s.maturityNum, { color: maturity.color }]}>{maturityScore}</Text>
                  <Text style={[s.maturitySlash, { color: colors.textMuted }]}>/100</Text>
                </View>
                <View style={[s.maturityBadge, { backgroundColor: maturity.color + "18", borderColor: maturity.color + "35" }]}>
                  <Text style={[s.maturityBadgeText, { color: maturity.color }]}>{maturity.label}</Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </View>

            <View style={[s.progressTrack, { backgroundColor: colors.border }]}>
              <View style={[s.progressFill, { width: `${maturityScore}%` as any, backgroundColor: maturity.color }]} />
            </View>
            <View style={s.progressLabels}>
              <Text style={[s.progressLabel, { color: colors.textDim }]}>{t("profile.maturity.passive")}</Text>
              <Text style={[s.progressLabel, { color: colors.textDim }]}>{t("profile.maturity.rational")}</Text>
              <Text style={[s.progressLabel, { color: colors.textDim }]}>{t("profile.maturity.speculative")}</Text>
            </View>
            <Text style={{ color: colors.textDim, fontSize: 10, marginTop: 8, lineHeight: 14 }}>
              {t("profile.maturity.note")}
            </Text>

            {maturityHistory.length > 0 && (
              <>
                <View style={[s.divider, { borderTopColor: colors.border }]} />
                <Text style={[s.histTitle, { color: colors.textMuted }]}>{t("profile.maturity.recentSignals")}</Text>
                {maturityHistory.slice(-3).reverse().map((ev, i) => (
                  <View key={i} style={[s.histRow, i > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
                    <View style={[s.histDelta, { backgroundColor: ev.delta >= 0 ? "#22c55e18" : "#ef444418" }]}>
                      <Text style={[s.histDeltaText, { color: ev.delta >= 0 ? "#22c55e" : "#ef4444" }]}>
                        {ev.delta >= 0 ? "+" : ""}{ev.delta}
                      </Text>
                    </View>
                    <Text style={[s.histSig, { color: colors.textSub }]} numberOfLines={1}>
                      {ev.signals.map((sig) => { const k = maturitySignalI18nKey(sig); return k ? t(k) : sig.replace(/_/g, " "); }).join(", ")}
                    </Text>
                    <Text style={[s.histScore, { color: colors.textMuted }]}>{ev.newScore}</Text>
                  </View>
                ))}
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* Mis rendimientos anuales — paridad Web (Diego, 2026-12-30: pidió
            esto y Nuvos Vault aquí en Perfil, sincronizados igual que en
            Web). Mismo componente/backend que Web, ver
            AnnualReturnsCard.tsx. */}
        <View style={{ marginTop: 28, marginHorizontal: 16 }}>
          <AnnualReturnsCard />
        </View>

        {/* Nuvos Vault — ya existía un ícono-link en el header (línea ~476),
            pero sin título/subtítulo era fácil de pasar por alto; esta es
            la misma tarjeta de discoverability-link que Web usa en su
            página de perfil (profile/page.tsx:889-907), 2026-12-30. */}
        <TouchableOpacity
          onPress={() => router.push("/vault" as any)}
          activeOpacity={0.7}
          style={{ marginTop: 10, marginHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 16, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flex: 1, minWidth: 0 }}>
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.accent + "1A", alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="archive-outline" size={21} color={colors.accentLight} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("vault.profileLinkTitle")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]} numberOfLines={1}>{t("vault.profileLinkSubtitle")}</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
        </TouchableOpacity>

        {/* Fortalezas y Puntos Ciegos + Tu Bitácora (Investment Graph) + Tus
            tesis moved out of these collapsibles into their own dedicated
            /journal screen (mirrors web's identical refactor) — this is now
            just a discoverability link, same as web's profile page. */}
        <TouchableOpacity
          onPress={() => router.push("/journal" as any)}
          activeOpacity={0.7}
          style={{ marginTop: 28, marginHorizontal: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 16, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flex: 1, minWidth: 0 }}>
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.accent + "1A", alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="create-outline" size={21} color={colors.accentLight} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("investmentJournal.profileLinkTitle")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]} numberOfLines={1}>{t("investmentJournal.profileLinkSubtitle")}</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
        </TouchableOpacity>

        {/* ── MENTOR ── */}
        {mentor && (
          <View style={s.section}>
            <View style={s.sectionHeader}>
              <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.mentor.sectionTitle")}</Text>
            </View>
            <View style={[s.mentorCard, { backgroundColor: colors.card, borderColor: mentor.color + "40" }]}>
              <View style={[s.mentorBand, { backgroundColor: mentor.color + "0d" }]}>
                {MENTOR_PHOTOS[mentor.id] ? (
                  <Image source={MENTOR_PHOTOS[mentor.id]} style={s.mentorPhoto} />
                ) : (
                  <View style={[s.mentorEmojiBox, { backgroundColor: mentor.color + "22" }]}>
                    <Text style={s.mentorEmoji}>{mentor.emoji}</Text>
                  </View>
                )}
                <View style={s.mentorInfo}>
                  <Text style={[s.mentorName, { color: colors.text }]}>{mentor.name}</Text>
                  <Text style={[s.mentorTitle, { color: colors.textMuted }]}>{mentor.title}</Text>
                  <View style={[s.mentorBadgeWrap, { backgroundColor: mentor.color + "20", borderColor: mentor.color + "40" }]}>
                    <Text style={[s.mentorBadgeText, { color: mentor.color }]}>{mentor.badge}</Text>
                  </View>
                </View>
              </View>
              <View style={[s.mentorPrinciples, { backgroundColor: colors.card }]}>
                {mentor.principles.map((p, i) => (
                  <View key={i} style={[s.principlePill, { borderColor: mentor.color + "28", backgroundColor: mentor.color + "08" }]}>
                    <View style={[s.principleDot, { backgroundColor: mentor.color }]} />
                    <Text style={[s.principleText, { color: colors.textSub }]}>{p}</Text>
                  </View>
                ))}
              </View>
            </View>
            <View style={{ marginTop: 10 }}>
              <MentorLetterCard mentor={mentor} colors={colors} />
            </View>
          </View>
        )}

        {/* ── PERFIL PSICOLÓGICO ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.psych.sectionTitle")}</Text>
            {savingPsy && <ActivityIndicator size="small" color={colors.accentLight} />}
          </View>
          <View style={[s.psyTwoCard, { backgroundColor: colors.card, borderColor: colors.border }]}>

            {/* ── Horizonte ── */}
            {(() => {
              const val = profile.quiz_answers?.q2;
              const label = val ? QUIZ_LABELS.q2[val] : null;
              return (
                <View style={[s.psyRow, { borderBottomColor: colors.border }]}>
                  <View style={[s.psyRowIcon, { backgroundColor: "rgba(34,197,94,0.12)" }]}>
                    <Ionicons name="time-outline" size={19} color="#22c55e" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.psyRowCat, { color: colors.textMuted }]}>{t("profile.psych.horizon")}</Text>
                    <Text style={[s.psyRowVal, { color: label ? colors.text : colors.textDim }]}>
                      {label ?? t("profile.psych.notCompleted")}
                    </Text>
                  </View>
                  {label ? (
                    <TouchableOpacity onPress={() => setPsyEditField("q2")}
                      style={{ backgroundColor: "rgba(34,197,94,0.12)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(34,197,94,0.3)" }}>
                      <Text style={{ color: "#22c55e", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{label}</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity onPress={() => setPsyEditField("q2")}
                      style={{ backgroundColor: "rgba(251,191,36,0.12)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(251,191,36,0.3)" }}>
                      <Text style={{ color: "#fbbf24", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{t("profile.psych.complete")}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })()}

            {/* ── Comportamiento / Perfil de riesgo ── */}
            {(() => {
              const rt = profile.risk_tolerance;
              const compLabel = RT_LABEL[rt] ?? rt;
              const compColor = RT_COLOR[rt] ?? "#f59e0b";
              return (
                <View style={[s.psyRow, { borderBottomColor: colors.border }]}>
                  <View style={[s.psyRowIcon, { backgroundColor: compColor + "18" }]}>
                    <Ionicons name="person-outline" size={19} color={compColor} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.psyRowCat, { color: colors.textMuted }]}>{t("profile.psych.behavior")}</Text>
                    <Text style={[s.psyRowVal, { color: colors.text }]}>{compLabel}</Text>
                  </View>
                  <TouchableOpacity onPress={() => setPsyEditField("risk_tolerance")}
                    style={{ backgroundColor: compColor + "18", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: compColor + "44" }}>
                    <Text style={{ color: compColor, fontSize: 11, fontFamily: "DMSans_700Bold" }}>{compLabel}</Text>
                  </TouchableOpacity>
                </View>
              );
            })()}

            {/* ── Reacción ante caídas ── */}
            {(() => {
              const val = profile.quiz_answers?.q1;
              const label = val ? QUIZ_LABELS.q1[val] : null;
              return (
                <View style={[s.psyRow, { borderBottomColor: colors.border }]}>
                  <View style={[s.psyRowIcon, { backgroundColor: "rgba(239,68,68,0.10)" }]}>
                    <Ionicons name="trending-down-outline" size={19} color="#ef4444" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.psyRowCat, { color: colors.textMuted }]}>{t("profile.psych.reaction")}</Text>
                    <Text style={[s.psyRowVal, { color: label ? colors.text : colors.textDim }]}>
                      {label ?? t("profile.psych.notCompleted")}
                    </Text>
                  </View>
                  {label ? (
                    <TouchableOpacity onPress={() => setPsyEditField("q1")}
                      style={{ backgroundColor: "rgba(239,68,68,0.10)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(239,68,68,0.25)" }}>
                      <Text style={{ color: "#ef4444", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{label}</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity onPress={() => setPsyEditField("q1")}
                      style={{ backgroundColor: "rgba(251,191,36,0.12)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(251,191,36,0.3)" }}>
                      <Text style={{ color: "#fbbf24", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{t("profile.psych.complete")}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })()}

            {/* ── Seguimiento del mercado ── */}
            {(() => {
              const val = profile.quiz_answers?.q5;
              const label = val ? QUIZ_LABELS.q5[val] : null;
              return (
                <View style={[s.psyRow, { borderBottomWidth: 0 }]}>
                  <View style={[s.psyRowIcon, { backgroundColor: "rgba(59,130,246,0.10)" }]}>
                    <Ionicons name="eye-outline" size={19} color="#3b82f6" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.psyRowCat, { color: colors.textMuted }]}>{t("profile.psych.marketTracking")}</Text>
                    <Text style={[s.psyRowVal, { color: label ? colors.text : colors.textDim }]}>
                      {label ?? t("profile.psych.notCompleted")}
                    </Text>
                  </View>
                  {label ? (
                    <TouchableOpacity onPress={() => setPsyEditField("q5")}
                      style={{ backgroundColor: "rgba(59,130,246,0.10)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(59,130,246,0.25)" }}>
                      <Text style={{ color: "#3b82f6", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{label}</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity onPress={() => setPsyEditField("q5")}
                      style={{ backgroundColor: "rgba(251,191,36,0.12)", borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, borderWidth: 1, borderColor: "rgba(251,191,36,0.3)" }}>
                      <Text style={{ color: "#fbbf24", fontSize: 11, fontFamily: "DMSans_700Bold" }}>{t("profile.psych.complete")}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              );
            })()}
          </View>
        </View>

        {/* ── MODAL EDICIÓN PERFIL PSICOLÓGICO ── */}
        <Modal
          visible={psyEditField !== null}
          transparent
          animationType="slide"
          onRequestClose={() => setPsyEditField(null)}
        >
          <TouchableOpacity
            style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end" }}
            activeOpacity={1}
            onPress={() => setPsyEditField(null)}
          >
            <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 40, gap: 12 }}
              onStartShouldSetResponder={() => true}>
              {/* Header */}
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                <Text style={{ color: colors.text, fontSize: 16, fontFamily: "DMSans_800ExtraBold" }}>
                  {psyEditField === "q2" ? t("profile.psych.questions.q2") :
                   psyEditField === "risk_tolerance" ? t("profile.psych.questions.risk_tolerance") :
                   psyEditField === "q1" ? t("profile.psych.questions.q1") :
                   t("profile.psych.questions.q5")}
                </Text>
                <TouchableOpacity onPress={() => setPsyEditField(null)}>
                  <Ionicons name="close" size={22} color={colors.textMuted} />
                </TouchableOpacity>
              </View>
              <Text style={{ color: colors.textMuted, fontSize: 12, marginBottom: 4 }}>
                {t("profile.psych.editHint")}
              </Text>

              {/* Options */}
              {psyEditField === "q2" && Object.entries(QUIZ_LABELS.q2).map(([key, text]) => {
                const active = profile.quiz_answers?.q2 === key;
                return (
                  <TouchableOpacity key={key} onPress={() => handlePsySave("q2", key)} disabled={savingPsy}
                    style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14,
                      backgroundColor: active ? "rgba(34,197,94,0.12)" : colors.bgRaised,
                      borderWidth: 1.5, borderColor: active ? "#22c55e" : colors.border }}>
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: active ? "#22c55e" : colors.border + "60",
                      alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: active ? "#fff" : colors.textMuted }}>{key}</Text>
                    </View>
                    <Text style={{ flex: 1, fontSize: 14, fontFamily: active ? "DMSans_700Bold" : "DMSans_500Medium", color: active ? colors.text : colors.textSub }}>{text}</Text>
                    {active && <Ionicons name="checkmark-circle" size={20} color="#22c55e" />}
                  </TouchableOpacity>
                );
              })}

              {psyEditField === "risk_tolerance" && [
                { key: "conservative", label: t("profile.psych.riskOptions.conservative.label"), color: "#3b82f6", desc: t("profile.psych.riskOptions.conservative.desc") },
                { key: "moderate",     label: t("profile.psych.riskOptions.moderate.label"),    color: "#f59e0b", desc: t("profile.psych.riskOptions.moderate.desc") },
                { key: "aggressive",   label: t("profile.psych.riskOptions.aggressive.label"),   color: "#ef4444", desc: t("profile.psych.riskOptions.aggressive.desc") },
              ].map(({ key, label, color, desc }) => {
                const active = profile.risk_tolerance === key;
                return (
                  <TouchableOpacity key={key} onPress={() => handlePsySave("risk_tolerance", key)} disabled={savingPsy}
                    style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14,
                      backgroundColor: active ? color + "12" : colors.bgRaised,
                      borderWidth: 1.5, borderColor: active ? color : colors.border }}>
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: active ? color : color + "30",
                      alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: active ? "#fff" : color }}>
                        {key === "conservative" ? "C" : key === "moderate" ? "M" : "A"}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontFamily: "DMSans_700Bold", color: active ? color : colors.text }}>{label}</Text>
                      <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 1 }}>{desc}</Text>
                    </View>
                    {active && <Ionicons name="checkmark-circle" size={20} color={color} />}
                  </TouchableOpacity>
                );
              })}

              {psyEditField === "q1" && Object.entries(QUIZ_LABELS.q1).map(([key, text]) => {
                const active = profile.quiz_answers?.q1 === key;
                const color = key === "A" ? "#ef4444" : key === "B" ? "#f59e0b" : key === "C" ? "#3b82f6" : "#22c55e";
                return (
                  <TouchableOpacity key={key} onPress={() => handlePsySave("q1", key)} disabled={savingPsy}
                    style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14,
                      backgroundColor: active ? color + "12" : colors.bgRaised,
                      borderWidth: 1.5, borderColor: active ? color : colors.border }}>
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: active ? color : color + "30",
                      alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: active ? "#fff" : color }}>{key}</Text>
                    </View>
                    <Text style={{ flex: 1, fontSize: 14, fontFamily: active ? "DMSans_700Bold" : "DMSans_500Medium", color: active ? colors.text : colors.textSub }}>{text}</Text>
                    {active && <Ionicons name="checkmark-circle" size={20} color={color} />}
                  </TouchableOpacity>
                );
              })}

              {psyEditField === "q5" && Object.entries(QUIZ_LABELS.q5).map(([key, text]) => {
                const active = profile.quiz_answers?.q5 === key;
                return (
                  <TouchableOpacity key={key} onPress={() => handlePsySave("q5", key)} disabled={savingPsy}
                    style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14,
                      backgroundColor: active ? "rgba(59,130,246,0.12)" : colors.bgRaised,
                      borderWidth: 1.5, borderColor: active ? "#3b82f6" : colors.border }}>
                    <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: active ? "#3b82f6" : colors.border + "60",
                      alignItems: "center", justifyContent: "center" }}>
                      <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: active ? "#fff" : colors.textMuted }}>{key}</Text>
                    </View>
                    <Text style={{ flex: 1, fontSize: 14, fontFamily: active ? "DMSans_700Bold" : "DMSans_500Medium", color: active ? colors.text : colors.textSub }}>{text}</Text>
                    {active && <Ionicons name="checkmark-circle" size={20} color="#3b82f6" />}
                  </TouchableOpacity>
                );
              })}

              {savingPsy && (
                <View style={{ alignItems: "center", paddingTop: 4 }}>
                  <ActivityIndicator size="small" color={colors.accentLight} />
                </View>
              )}
            </View>
          </TouchableOpacity>
        </Modal>

        {/* ── NIVEL DE CONOCIMIENTO ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.level.sectionTitle")}</Text>
            {savingLevel && <ActivityIndicator size="small" color={colors.accentLight} />}
          </View>
          <View style={[s.levelCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {[
              { key: "B", label: t("profile.level.basic.label"),       emoji: "leaf-outline", desc: t("profile.level.basic.desc"),      color: "#22c55e" },
              { key: "C", label: t("profile.level.intermediate.label"),   emoji: "trending-up-outline", desc: t("profile.level.intermediate.desc"),       color: "#3b82f6" },
              { key: "D", label: t("profile.level.advanced.label"),     emoji: "locate-outline", desc: t("profile.level.advanced.desc"),       color: "#a855f7" },
            ].map((opt, i) => {
              const isActive = profile.quiz_answers?.q3 === opt.key || profile.knowledge_level === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  style={[
                    s.levelOption,
                    { borderColor: isActive ? opt.color : colors.border, backgroundColor: isActive ? opt.color + "12" : colors.bgRaised },
                    i < 2 && { marginRight: 6 },
                  ]}
                  onPress={() => handleLevelChange(opt.key)}
                  disabled={savingLevel}
                  activeOpacity={0.75}
                >
                  <View style={{ width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center", marginBottom: 8, backgroundColor: opt.color + (isActive ? "26" : "14") }}>
                    <Ionicons name={opt.emoji as any} size={18} color={opt.color} />
                  </View>
                  <Text style={[s.levelOptLabel, { color: isActive ? opt.color : colors.text }]}>{opt.label}</Text>
                  <Text style={[s.levelOptDesc, { color: colors.textMuted }]}>{opt.desc}</Text>
                  {isActive && (
                    <View style={{ position: "absolute", top: 8, right: 8, width: 18, height: 18, borderRadius: 9, backgroundColor: opt.color, alignItems: "center", justifyContent: "center" }}>
                      <Ionicons name="checkmark" size={11} color="white" />
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* ── REFERIDOS ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.referral.sectionTitle")}</Text>
          </View>
          <View style={[s.referralCard, { backgroundColor: colors.card, borderColor: "#f59e0b45" }]}>
            <View style={[s.referralHeader, { backgroundColor: "#f59e0b08", borderBottomColor: colors.border }]}>
              <View style={[s.referralIconBox, { backgroundColor: "#f59e0b18" }]}>
                <Ionicons name="gift-outline" size={22} color="#f59e0b" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[s.referralTitle, { color: colors.text }]}>{t("profile.referral.title")}</Text>
                <Text style={[s.referralSub, { color: colors.textMuted }]}>{t("profile.referral.subtitle")}</Text>
              </View>
            </View>

            {referralStats && (
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
                <Ionicons name="people" size={14} color="#f59e0b" />
                <Text style={[s.referralStatNum, { color: "#f59e0b" }]}>{referralStats.referred_count}</Text>
                <Text style={[s.referralStatLabel, { color: colors.textMuted }]}>{t("profile.referral.referredFriends")}</Text>
              </View>
            )}

            <View style={{ padding: 14, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
              {[
                { friends: 1, reward: t("profile.referral.tier1Reward"), icon: null as any },
                { friends: 2, reward: t("profile.referral.tier2Reward"), icon: "videocam-outline" as any },
                { friends: 3, reward: t("profile.referral.tier3Reward"), icon: "document-text-outline" as any },
              ].map((tier) => {
                const done = (referralStats?.referred_count ?? 0) >= tier.friends;
                return (
                  <View key={tier.friends} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: done ? "#22c55e14" : colors.bgRaised }}>
                    <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: done ? "#22c55e" : colors.border }}>
                      <Ionicons name={done ? "checkmark" : "lock-closed"} size={done ? 14 : 11} color={done ? "#fff" : colors.textMuted} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>
                        {t("profile.referral.tierN", { count: tier.friends })}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        {tier.icon && <Ionicons name={tier.icon} size={11} color={colors.textMuted} />}
                        <Text style={{ fontSize: 11, color: colors.textMuted }}>{tier.reward}</Text>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>

            {referralStats && referralStats.free_1on1_sessions > 0 && (
              <View style={{ padding: 14, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
                {referralStats.free_1on1_sessions > 0 && (
                  <TouchableOpacity
                    disabled={redeemingSession}
                    onPress={async () => {
                      setRedeemingSession(true);
                      try {
                        await referralApi.redeemSession();
                        setReferralStats((prev) => prev && { ...prev, free_1on1_sessions: prev.free_1on1_sessions - 1 });
                        router.push(`/chat?msg=${encodeURIComponent(t("profile.referral.redeemSessionMsg"))}&autosend=1` as any);
                      } finally {
                        setRedeemingSession(false);
                      }
                    }}
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 11, borderRadius: 12, backgroundColor: "#6366f11f", borderWidth: 1, borderColor: "#6366f14d", opacity: redeemingSession ? 0.6 : 1 }}
                  >
                    <Ionicons name="videocam-outline" size={15} color="#6366f1" />
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: "#6366f1" }}>
                      {t("profile.referral.redeemSession", { count: referralStats.free_1on1_sessions })}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            <View style={{ padding: 14, gap: 10 }}>
              <View style={[s.referralLinkRow, { backgroundColor: colors.bg, borderColor: colors.border }]}>
                <Text style={[s.referralLink, { color: colors.textSub }]} numberOfLines={1}>
                  {referralCode ? `nuvosai.com/join?ref=${referralCode}` : t("profile.referral.loading")}
                </Text>
                <TouchableOpacity
                  onPress={() => {
                    if (!referralCode) return;
                    Share.share({ message: `https://nuvosai.com/join?ref=${referralCode}` });
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 2000);
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name={copiedLink ? "checkmark" : "copy-outline"} size={16} color={copiedLink ? "#22c55e" : colors.textMuted} />
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                style={[s.referralShareBtn, { backgroundColor: "#f59e0b10", borderColor: "#f59e0b35" }]}
                onPress={() => {
                  if (!referralCode) return;
                  posthog.capture("referral_link_shared", { referral_code: referralCode });
                  Share.share({
                    // The message already contains the link; a separate `url` made iOS show it twice.
                    message: t("profile.referral.shareMessage", { url: `https://nuvosai.com/join?ref=${referralCode}` }),
                  });
                }}
              >
                <Ionicons name="share-social-outline" size={16} color="#f59e0b" />
                <Text style={[s.referralShareText, { color: "#f59e0b" }]}>{t("profile.referral.share")}</Text>
              </TouchableOpacity>
              <Text style={[s.referralNote, { color: colors.textDim }]}>
                {t("profile.referral.note")}
              </Text>
            </View>
          </View>
        </View>

        {/* ── IMPORTACIÓN AUTOMÁTICA POR CORREO ── */}
        <View style={s.section}>
          <EmailImportCard />
        </View>

        {/* ── USO DE TU PLAN / USO EXTRA (Diego, 2026-09-29) ── */}
        {isPremium && (
          <View style={s.section}>
            <View style={s.sectionHeader}>
              <Text style={[s.sectionTitle, { color: colors.text }]}>{t("usage.title")}</Text>
            </View>
            <UsageMeterCard />
          </View>
        )}

        {/* ── PANTALLA DE INICIO ── */}
        <View style={s.section}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.settingsTitle")}</Text>
          </View>
          <TouchableOpacity
            onPress={() => setStartScreenPickerOpen(true)}
            activeOpacity={0.85}
            style={[s.linkRow, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "rgba(99,102,241,0.12)", alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="home-outline" size={22} color="#6366f1" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.startScreen.sectionTitle")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]}>
                {START_SCREEN_OPTIONS.find((o) => o.key === (startScreen ?? "home"))?.label ?? t("profile.startScreen.options.home")}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {/* ── IDIOMA ── */}
        <View style={[s.section, { marginTop: 10 }]}>
          <TouchableOpacity
            onPress={() => setLanguagePickerOpen(true)}
            activeOpacity={0.85}
            style={[s.linkRow, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "rgba(0,212,126,0.12)", alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="language-outline" size={22} color="#00d47e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.language")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]}>
                {LANGUAGE_OPTIONS.find((o) => o.key === language)?.label ?? "Español"}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {/* ── PRODUCTOS ── */}
        <View style={[s.section, { marginTop: 10 }]}>
          <TouchableOpacity
            onPress={() => router.push("/products")}
            activeOpacity={0.85}
            style={[s.linkRow, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: "rgba(0,212,126,0.1)", alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="bag-handle-outline" size={21} color="#00d47e" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.products.sectionTitle")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]}>{t("profile.products.sectionSubtitle")}</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {/* ── NUVOS WRAPPED ── */}
        <View style={[s.section, { marginBottom: 0 }]}>
          <View style={s.sectionHeader}>
            <Text style={[s.sectionTitle, { color: colors.text }]}>{t("profile.reportsTitle")}</Text>
          </View>
          <TouchableOpacity
            onPress={() => {
              if (isWrappedWindowOpenLocal(new Date())) {
                router.push("/wrapped");
              } else {
                setWrappedLockedOpen(true);
              }
            }}
            activeOpacity={0.85}
            style={[s.linkRow, { backgroundColor: colors.card, borderColor: colors.accent + "40" }]}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="sparkles" size={20} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.wrapped.title", { year: new Date().getFullYear() })}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]}>{t("profile.wrapped.subtitle")}</Text>
            </View>
            <View style={[s.linkCta, { backgroundColor: colors.accent + "1A" }]}><Text style={[s.linkCtaText, { color: colors.accentLight }]}>{t("profile.wrapped.cta")}</Text></View>
          </TouchableOpacity>
        </View>

        {/* ── NUVOS WRAPPED — "not available yet" flashcard ── */}
        <Modal visible={wrappedLockedOpen} transparent animationType="fade" onRequestClose={() => setWrappedLockedOpen(false)}>
          <TouchableOpacity
            style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.7)", alignItems: "center", justifyContent: "center", padding: 24 }}
            activeOpacity={1}
            onPress={() => setWrappedLockedOpen(false)}
          >
            <View
              onStartShouldSetResponder={() => true}
              style={{ width: "100%", maxWidth: 380, borderRadius: 24, padding: 24, backgroundColor: colors.card, borderWidth: 1, borderColor: "rgba(0,232,135,0.25)", alignItems: "center" }}
            >
              <TouchableOpacity
                onPress={() => setWrappedLockedOpen(false)}
                style={{ position: "absolute", top: 14, right: 14, width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(127,127,127,0.08)" }}
              >
                <Ionicons name="close" size={16} color={colors.textMuted} />
              </TouchableOpacity>
              <View style={{ width: 56, height: 56, borderRadius: 18, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center", marginBottom: 12 }}>
                <Ionicons name="sparkles" size={26} color="#fff" />
              </View>
              <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center", marginBottom: 8 }}>
                {t("profile.wrappedLocked.title", { year: new Date().getFullYear() })}
              </Text>
              <Text style={{ fontSize: 13.5, color: colors.textMuted, textAlign: "center", lineHeight: 19, marginBottom: 20 }}>
                {t("profile.wrappedLocked.body")}
              </Text>
              {wrappedNotifyRequested ? (
                <Text style={{ fontSize: 13.5, fontFamily: "DMSans_800ExtraBold", color: "#00d47e" }}>{t("profile.wrappedLocked.confirmed")}</Text>
              ) : (
                <TouchableOpacity
                  onPress={async () => {
                    setWrappedNotifyRequested(true);
                    try { await wrappedApi.notifyMe(); } catch { /* opt-in is best-effort; button already reflects success */ }
                  }}
                  style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 16, paddingVertical: 14, backgroundColor: "#00d47e" }}
                >
                  <Ionicons name="notifications" size={16} color="#04140c" />
                  <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: "#04140c" }}>{t("profile.wrappedLocked.notifyMe")}</Text>
                </TouchableOpacity>
              )}
            </View>
          </TouchableOpacity>
        </Modal>

        {/* ── NUVOS MONTHLY REPORT — monthly counterpart to Wrapped ── */}
        <View style={[s.section, { marginBottom: 0, marginTop: 10 }]}>
          <TouchableOpacity
            onPress={() => router.push("/monthly-report")}
            activeOpacity={0.85}
            style={[s.linkRow, { backgroundColor: colors.card, borderColor: colors.accent + "40" }]}
          >
            <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" }}>
              <Ionicons name="compass" size={21} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.monthlyReport.title")}</Text>
              <Text style={[s.linkSub, { color: colors.textMuted }]}>{t("profile.monthlyReport.subtitle")}</Text>
            </View>
            <View style={[s.linkCta, { backgroundColor: colors.accent + "1A" }]}><Text style={[s.linkCtaText, { color: colors.accentLight }]}>{t("profile.monthlyReport.cta")}</Text></View>
          </TouchableOpacity>
        </View>

        {/* ── INCOMING DUO INVITE — consent fix, Sep 2026. Someone else
             invited THIS account; nothing was granted/shared automatically
             — show it explicitly and require accept/decline. ── */}
        {duoIncomingInvite?.pending && (
          <View style={s.section}>
            <Text style={[s.plansSectionLabel, { color: colors.textMuted }]}>{t("profile.duo.sectionLabel")}</Text>
            <View style={{ backgroundColor: "rgba(245,158,11,0.08)", borderRadius: 20, borderWidth: 1, borderColor: "rgba(245,158,11,0.35)", padding: 16, gap: 12 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: "rgba(245,158,11,0.16)", alignItems: "center", justifyContent: "center" }}>
                  <Ionicons name="people" size={20} color="#f59e0b" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.duo.inviteReceivedTitle")}</Text>
                  <Text style={[s.linkSub, { color: colors.textMuted }]}>
                    {t("profile.duo.inviteReceivedBody", { name: duoIncomingInvite.primary_name })}
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <TouchableOpacity
                  disabled={duoResponding}
                  onPress={() => respondToDuoInvite(false)}
                  activeOpacity={0.8}
                  style={{ flex: 1, paddingVertical: 12, borderRadius: 14, alignItems: "center", backgroundColor: colors.bgRaised, borderWidth: 1, borderColor: colors.border }}
                >
                  <Text style={{ fontFamily: "DMSans_800ExtraBold", fontSize: 14, color: colors.textMuted }}>{t("profile.duo.decline")}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={duoResponding}
                  onPress={() => respondToDuoInvite(true)}
                  activeOpacity={0.8}
                  style={{ flex: 1, paddingVertical: 12, borderRadius: 14, alignItems: "center", backgroundColor: duoResponding ? "rgba(245,158,11,0.4)" : "#f59e0b" }}
                >
                  <Text style={{ fontFamily: "DMSans_800ExtraBold", fontSize: 14, color: "#fff" }}>
                    {duoResponding ? t("profile.duo.saving") : t("profile.duo.accept")}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        )}

        {/* ── PLAN DÚO — secondary account management ── */}
        {isPremium && (duoPending || duoSecondaryEmail) && (
          <View style={s.section}>
            <Text style={[s.plansSectionLabel, { color: colors.textMuted }]}>{t("profile.duo.sectionLabel")}</Text>
            <View style={{ backgroundColor: "rgba(59,130,246,0.08)", borderRadius: 20, borderWidth: 1, borderColor: "rgba(59,130,246,0.3)", padding: 16, gap: 12 }}>
              {/* Header */}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: "rgba(59,130,246,0.16)", alignItems: "center", justifyContent: "center" }}>
                  <Ionicons name="people" size={20} color="#3b82f6" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[s.linkTitle, { color: colors.text }]}>{t("profile.duo.secondaryAccount")}</Text>
                  <Text style={{ fontSize: 12, color: duoInviteStatus === "pending" ? "#f59e0b" : colors.textMuted, marginTop: 2 }}>
                    {duoSecondaryEmail && duoInviteStatus === "pending"
                      ? t("profile.duo.awaitingAcceptance", { email: duoSecondaryEmail })
                      : duoSecondaryEmail
                      ? t("profile.duo.sharingWith", { email: duoSecondaryEmail })
                      : t("profile.duo.noSecondAccount")}
                  </Text>
                </View>
                {duoSecondaryEmail && !duoEditing && (
                  <TouchableOpacity
                    onPress={() => { setDuoInput(duoSecondaryEmail); setDuoEditing(true); setDuoError(""); }}
                    activeOpacity={0.8}
                    style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12, backgroundColor: "rgba(59,130,246,0.14)", borderWidth: 1, borderColor: "rgba(59,130,246,0.3)" }}
                  >
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: "#3b82f6" }}>{t("profile.duo.edit")}</Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* Input area — shown when pending or editing */}
              {(duoEditing || !duoSecondaryEmail) && (
                <>
                  <TextInput
                    value={duoInput}
                    onChangeText={(val) => { setDuoInput(val); setDuoError(""); }}
                    placeholder={t("profile.duo.emailPlaceholder")}
                    placeholderTextColor={colors.textDim}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    style={{
                      padding: 13,
                      backgroundColor: colors.bgRaised,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: duoInput.includes("@") ? "rgba(59,130,246,0.5)" : colors.border,
                      color: colors.text,
                      fontSize: 14,
                    }}
                  />
                  {!!duoError && (
                    <Text style={{ fontSize: 12, color: "#f87171" }}>{duoError}</Text>
                  )}
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    {duoEditing && (
                      <TouchableOpacity
                        onPress={() => { setDuoEditing(false); setDuoInput(duoSecondaryEmail ?? ""); setDuoError(""); }}
                        activeOpacity={0.8}
                        style={{ flex: 1, paddingVertical: 12, borderRadius: 14, alignItems: "center", backgroundColor: colors.bgRaised, borderWidth: 1, borderColor: colors.border }}
                      >
                        <Text style={{ fontFamily: "DMSans_700Bold", fontSize: 14, color: colors.textMuted }}>{t("common.cancel")}</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      disabled={duoSaving || !duoInput.includes("@")}
                      onPress={async () => {
                        setDuoSaving(true); setDuoError("");
                        try {
                          await billingApi.duoSetup(duoInput.trim().toLowerCase());
                          setDuoSecondaryEmail(duoInput.trim().toLowerCase());
                          setDuoPending(false);
                          setDuoInviteStatus("pending");
                          setDuoEditing(false);
                        } catch (err: any) {
                          setDuoError(err?.response?.data?.detail ?? t("profile.genericSaveError"));
                        } finally { setDuoSaving(false); }
                      }}
                      activeOpacity={0.8}
                      style={{ flex: 1, paddingVertical: 12, borderRadius: 14, alignItems: "center", backgroundColor: duoSaving || !duoInput.includes("@") ? "rgba(59,130,246,0.2)" : "#3b82f6" }}
                    >
                      <Text style={{ fontFamily: "DMSans_800ExtraBold", fontSize: 14, color: duoSaving || !duoInput.includes("@") ? colors.textMuted : "#fff" }}>
                        {duoSaving ? t("profile.duo.saving") : t("common.save")}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}

              {/* Comparación de progreso con la pareja */}
              {duoPartner?.paired && (
                <View style={{ paddingTop: 12, marginTop: 4, borderTopWidth: 1, borderTopColor: "rgba(59,130,246,0.2)" }}>
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 8 }}>
                    {t("profile.duo.compareWith", { name: duoPartner.partner_name })}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
                    <Text style={{ flex: 1, fontSize: 10, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>{t("profile.duo.you")}</Text>
                    <Text style={{ flex: 1, fontSize: 10, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>{duoPartner.partner_name}</Text>
                  </View>
                  {DUO_METRIC_DEFS.map((m) => {
                    const mine = duoPartner!.my_summary?.[m.key];
                    const theirs = duoPartner!.partner_summary?.[m.key];
                    if (mine === undefined && theirs === undefined) return null;
                    return (
                      <View key={m.key} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
                        <View style={{ flex: 1, backgroundColor: colors.bgRaised, borderRadius: 12, padding: 8 }}>
                          <Text style={{ fontSize: 9, color: colors.textMuted }}>{m.label}</Text>
                          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                            {mine !== undefined ? m.format(mine) : "—"}
                          </Text>
                        </View>
                        <View style={{ flex: 1, backgroundColor: colors.bgRaised, borderRadius: 12, padding: 8 }}>
                          <Text style={{ fontSize: 9, color: colors.textMuted }}>{m.label}</Text>
                          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                            {theirs !== undefined ? m.format(theirs) : "—"}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        )}

        {/* ── MIS LLAMADAS — voice call transcripts ── */}
        {voiceCalls.length > 0 && (
          <View style={s.section}>
            <TouchableOpacity
              onPress={() => setVoiceCallsOpen((v) => !v)}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
            >
              <Text style={[s.plansSectionLabel, { color: colors.textMuted }]}>{t("profile.voiceCalls.sectionLabel", { count: voiceCalls.length })}</Text>
              <Ionicons name={voiceCallsOpen ? "chevron-up" : "chevron-down"} size={16} color={colors.textMuted} />
            </TouchableOpacity>
            {voiceCallsOpen && (
              <View style={{ backgroundColor: colors.card, borderRadius: 16, borderWidth: 1, borderColor: colors.border, marginTop: 8, overflow: "hidden" }}>
                {voiceCalls.map((call, i) => {
                  const date = new Date(call.started_at);
                  const dateStr = date.toLocaleDateString("es", { day: "numeric", month: "short", year: "numeric" });
                  const timeStr = date.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
                  const mins = Math.floor(call.duration_seconds / 60);
                  const secs = call.duration_seconds % 60;
                  const isOpen = expandedCallId === call.id;
                  return (
                    <View key={call.id} style={{ borderTopWidth: i > 0 ? 1 : 0, borderTopColor: colors.border }}>
                      <TouchableOpacity
                        onPress={() => toggleCallExpand(call.id)}
                        style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 14 }}
                      >
                        <View style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: "rgba(0,185,109,0.12)", alignItems: "center", justifyContent: "center" }}>
                          <Ionicons name="call-outline" size={16} color={colors.accent} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 13, fontFamily: "DMSans_700Bold", color: colors.text }}>{dateStr} · {timeStr}</Text>
                          <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 1 }}>{mins}:{String(secs).padStart(2, "0")} min</Text>
                        </View>
                        <TouchableOpacity onPress={() => handleDeleteCall(call.id)} style={{ padding: 6 }}>
                          <Ionicons name="trash-outline" size={14} color={colors.textDim} />
                        </TouchableOpacity>
                        <Ionicons name={isOpen ? "chevron-up" : "chevron-down"} size={16} color={colors.textMuted} />
                      </TouchableOpacity>
                      {isOpen && (
                        <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 6 }}>
                          {(callDetail[call.id] || []).length === 0 ? (
                            <Text style={{ fontSize: 11, color: colors.textDim }}>{t("profile.voiceCalls.loading")}</Text>
                          ) : (
                            callDetail[call.id].map((turn, idx) => (
                              <View
                                key={idx}
                                style={{
                                  alignSelf: turn.role === "user" ? "flex-end" : "flex-start",
                                  maxWidth: "85%",
                                  backgroundColor: turn.role === "user" ? colors.bgRaised : "rgba(0,185,109,0.08)",
                                  borderRadius: 12,
                                  paddingHorizontal: 12,
                                  paddingVertical: 8,
                                }}
                              >
                                <Text style={{ fontSize: 12, color: colors.text }}>{turn.text}</Text>
                              </View>
                            ))
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* ── BOTTOM ── */}
        <View style={{ marginTop: 28, gap: 10, paddingBottom: 20 }}>
          {/* Notificaciones y Soporte — movidos aquí desde el drawer, ahora
              viven dentro de Perfil; el tap abre la pantalla normal. */}
          <View style={{ flexDirection: "row", gap: 10, marginHorizontal: 16 }}>
            <TouchableOpacity
              onPress={() => router.push("/(tabs)/notifications")}
              activeOpacity={0.85}
              style={{ flex: 1, padding: 16, borderRadius: 20, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
            >
              <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: "rgba(0,212,126,0.15)", alignItems: "center", justifyContent: "center" }}>
                <Ionicons name="notifications-outline" size={18} color="#00d47e" />
              </View>
              <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginTop: 10 }}>{t("profile.marketNews")}</Text>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t("profile.notificationsSubtitle")}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => router.push("/(tabs)/support")}
              activeOpacity={0.85}
              style={{ flex: 1, padding: 16, borderRadius: 20, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
            >
              <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: "rgba(59,130,246,0.15)", alignItems: "center", justifyContent: "center" }}>
                <Ionicons name="headset-outline" size={18} color="#3b82f6" />
              </View>
              <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginTop: 10 }}>{t("common.nav.support")}</Text>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t("profile.supportSubtitle")}</Text>
            </TouchableOpacity>
          </View>

          <View style={{ flexDirection: "row", justifyContent: "center", gap: 20, paddingVertical: 4 }}>
            <TouchableOpacity onPress={() => Linking.openURL("https://nuvosai.com/privacy")}>
              <Text style={[s.legalLink, { color: colors.textDim }]}>{t("profile.bottom.privacyPolicy")}</Text>
            </TouchableOpacity>
            <Text style={{ color: colors.textDim, fontSize: 11 }}>·</Text>
            <TouchableOpacity onPress={() => Linking.openURL("https://nuvosai.com/terms")}>
              <Text style={[s.legalLink, { color: colors.textDim }]}>{t("profile.bottom.termsOfUse")}</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[s.actionBtn, { borderColor: colors.border + "70", backgroundColor: "transparent", marginHorizontal: 16 }]}
            onPress={() => setTutorialFromProfile(true)}
          >
            <Ionicons name="help-circle-outline" size={17} color={colors.textSub} />
            <Text style={[s.actionBtnText, { color: colors.textSub }]}>{t("profile.bottom.viewTutorial")}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[s.actionBtn, { borderColor: "#ef444432", backgroundColor: "#ef44440a", marginHorizontal: 16 }]}
            onPress={handleLogout}
          >
            <Ionicons name="log-out-outline" size={17} color="#ef4444" />
            <Text style={[s.actionBtnText, { color: "#ef4444" }]}>{t("profile.bottom.logout")}</Text>
          </TouchableOpacity>

          {/* Cuenta — Diego, 2026-10-20: Apple App Store review (build 36)
              rejected for "no account deletion" even though the real,
              working flow existed since May — the reviewer almost
              certainly just missed it, a small dim text link with no
              icon and no section heading. Now a clearly labeled "Cuenta"
              section with a full solid-red button, heavier than Logout's
              own outline style since this is the more severe action.
              Same confirm flow, same real DELETE /api/auth/account call. */}
          <Text style={{ color: colors.textDim, fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.5, textAlign: "center", marginTop: 8 }}>
            {t("profile.bottom.accountSectionTitle", "Cuenta")}
          </Text>
          <TouchableOpacity
            style={[s.actionBtn, { borderColor: "#ef4444", backgroundColor: "#ef4444", marginHorizontal: 16 }]}
            onPress={handleDeleteAccount}
          >
            <Ionicons name="trash-outline" size={17} color="#fff" />
            <Text style={[s.actionBtnText, { color: "#fff" }]}>{t("profile.bottom.deleteAccount")}</Text>
          </TouchableOpacity>
        </View>

      </ScrollView>

      <ProgressModal visible={progressOpen} onClose={() => setProgressOpen(false)} />
      <TutorialModal visible={tutorialFromProfile} onClose={() => setTutorialFromProfile(false)} />
      <PaywallModal visible={paywallOpen} onClose={() => setPaywallOpen(false)} reason={t("mobileDecisionDiary.heroTitle")} />

      {/* ── Start Screen Picker ── */}
      <Modal visible={startScreenPickerOpen} transparent animationType="slide" onRequestClose={() => setStartScreenPickerOpen(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" }}>
          <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 40, gap: 12 }}>
            <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 4 }}>{t("profile.startScreen.modalTitle")}</Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginBottom: 8 }}>{t("profile.startScreen.modalSubtitle")}</Text>
            {START_SCREEN_OPTIONS.map((opt) => {
              const active = (startScreen ?? "home") === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => {
                    AsyncStorage.setItem(HOME_SCREEN_KEY, opt.key).catch(() => {});
                    setStartScreenState(opt.key);
                    setStartScreenPickerOpen(false);
                  }}
                  activeOpacity={0.8}
                  style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 14, borderRadius: 16, backgroundColor: active ? opt.color + "14" : colors.bgRaised, borderWidth: 1.5, borderColor: active ? opt.color : "transparent" }}
                >
                  <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: active ? opt.color + "22" : colors.border, alignItems: "center", justifyContent: "center" }}>
                    <Ionicons name={opt.icon as any} size={20} color={active ? opt.color : colors.textMuted} />
                  </View>
                  <Text style={{ flex: 1, fontSize: 15, fontFamily: "DMSans_700Bold", color: active ? opt.color : colors.text }}>{opt.label}</Text>
                  {active && <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: opt.color, alignItems: "center", justifyContent: "center" }}><View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#fff" }} /></View>}
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </Modal>

      {/* ── Language Picker ── */}
      <Modal visible={languagePickerOpen} transparent animationType="slide" onRequestClose={() => setLanguagePickerOpen(false)}>
        <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" }}>
          <View style={{ backgroundColor: colors.card, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 40, gap: 12 }}>
            <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 4 }}>{t("profile.languagePickerTitle")}</Text>
            <Text style={{ fontSize: 13, color: colors.textMuted, marginBottom: 8 }}>{t("profile.languagePickerSubtitle")}</Text>
            {LANGUAGE_OPTIONS.map((opt) => {
              const active = language === opt.key;
              return (
                <TouchableOpacity
                  key={opt.key}
                  onPress={() => {
                    setLanguage(opt.key);
                    setLanguagePickerOpen(false);
                  }}
                  activeOpacity={0.8}
                  style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: 14, borderRadius: 16, backgroundColor: active ? opt.color + "14" : colors.bgRaised, borderWidth: 1.5, borderColor: active ? opt.color : "transparent" }}
                >
                  <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: active ? opt.color + "22" : colors.border, alignItems: "center", justifyContent: "center" }}>
                    <Ionicons name={opt.icon as any} size={20} color={active ? opt.color : colors.textMuted} />
                  </View>
                  <Text style={{ flex: 1, fontSize: 15, fontFamily: "DMSans_700Bold", color: active ? opt.color : colors.text }}>{opt.label}</Text>
                  {active && <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: opt.color, alignItems: "center", justifyContent: "center" }}><View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: "#fff" }} /></View>}
                </TouchableOpacity>
              );
            })}
          </View>
        </View>
      </Modal>

    </SafeAreaView>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.bg },
    content: { paddingBottom: 8, gap: 0 },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
    emptyText: { fontSize: 15 },

    // ── Header ──
    header: {
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerGreet: { fontSize: 11, fontFamily: "DMSans_700Bold", letterSpacing: 1.1, textTransform: "uppercase", marginBottom: 2 },
    headerName: { fontSize: 22, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.5 },
    iconBtn: {
      width: 38, height: 38, borderRadius: 19, borderWidth: 1,
      alignItems: "center", justifyContent: "center",
    },

    // ── Sections ──
    section: { marginTop: 28, paddingHorizontal: 16 },
    sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
    sectionTitle: { fontSize: 18, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.4 },
    sectionLink: { fontSize: 13, fontFamily: "DMSans_600SemiBold" },

    // ── Hero card ──
    heroCard: {
      marginHorizontal: 16, marginTop: 16,
      borderRadius: 24, borderWidth: 1,
      backgroundColor: c.card, overflow: "hidden",
      shadowColor: "#00b96d", shadowOpacity: 0.16, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 6,
    },
    heroBand: { height: 96, overflow: "hidden" },
    heroAvatarRow: { alignItems: "center", marginTop: -50 },
    heroRing: {
      width: 100, height: 100, borderRadius: 50, borderWidth: 5,
      alignItems: "center", justifyContent: "center", position: "relative",
      backgroundColor: c.bg,
    },
    heroAvatar: { width: 90, height: 90, borderRadius: 45, alignItems: "center", justifyContent: "center" },
    heroAvatarLetter: { color: "white", fontSize: 34, fontFamily: "DMSans_800ExtraBold", letterSpacing: -1 },
    cameraBtn: {
      position: "absolute", bottom: 2, right: 2,
      width: 30, height: 30, borderRadius: 15, borderWidth: 3,
      alignItems: "center", justifyContent: "center",
    },
    heroBody: { alignItems: "center", paddingHorizontal: 16, paddingTop: 10, paddingBottom: 16 },
    heroName: { fontSize: 24, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.6, marginBottom: 10 },
    heroTags: { flexDirection: "row", gap: 7, flexWrap: "wrap", justifyContent: "center", marginBottom: 4 },
    heroTag: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 6 },
    heroTagText: { fontSize: 12, fontFamily: "DMSans_700Bold" },
    heroStats: {
      flexDirection: "row", width: "100%",
      borderWidth: 1, borderRadius: 16, paddingVertical: 14, marginTop: 16,
    },
    heroStat: { flex: 1, alignItems: "center" },
    heroStatVal: { fontSize: 17, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.4, marginBottom: 3 },
    heroStatLabel: { fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.7 },
    heroDivider: { width: StyleSheet.hairlineWidth, marginVertical: 2 },

    // ── Meta card ──
    metaCard: {
      marginHorizontal: 16, marginTop: 16,
      borderRadius: 20, borderWidth: 1,
      borderColor: "rgba(0,212,126,0.3)",
      backgroundColor: "rgba(0,212,126,0.07)",
      padding: 16,
    },
    metaIconBox: {
      width: 52, height: 52, borderRadius: 15,
      backgroundColor: "#00b96d",
      alignItems: "center", justifyContent: "center",
    },
    metaCaption: { fontSize: 10, fontFamily: "DMSans_700Bold", letterSpacing: 1.2, textTransform: "uppercase", color: "rgba(0,212,126,0.55)", marginBottom: 2 },
    metaLabel: { fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: "#00d47e", letterSpacing: -0.3 },
    metaAmount: { fontSize: 13, fontFamily: "DMSans_600SemiBold", marginTop: 2 },
    metaHorizonBadge: {
      alignItems: "center", justifyContent: "center",
      backgroundColor: "rgba(0,212,126,0.12)", borderRadius: 12,
      paddingHorizontal: 10, paddingVertical: 7, borderWidth: 1, borderColor: "rgba(0,212,126,0.28)",
      minWidth: 50,
    },
    metaHorizonVal: { color: "#00d47e", fontSize: 16, fontFamily: "DMSans_800ExtraBold", lineHeight: 18 },
    metaHorizonUnit: { color: "rgba(0,212,126,0.65)", fontSize: 9, fontFamily: "DMSans_600SemiBold", marginTop: 1 },

    // ── Insight card ──
    insightCard: {
      marginHorizontal: 16, marginTop: 16,
      borderRadius: 20, borderWidth: 1, padding: 16,
    },
    insightIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },

    // ── Risk card ──
    riskCard: {
      borderRadius: 20, borderWidth: 1, padding: 18,
      shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 10, shadowOffset: { width: 0, height: 2 },
    },
    riskTopRow: { flexDirection: "row", alignItems: "flex-start", gap: 14, marginBottom: 18 },
    riskIconBox: { width: 52, height: 52, borderRadius: 16, alignItems: "center", justifyContent: "center" },
    riskLabel: { fontSize: 17, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3, marginBottom: 4 },
    riskDesc: { fontSize: 12, lineHeight: 17 },
    riskSegments: { flexDirection: "row", gap: 5, marginBottom: 7, alignItems: "center" },
    riskSegment: { flex: 1, borderRadius: 4 },
    riskSegmentLabels: { flexDirection: "row" },
    riskSegmentLabel: { flex: 1, fontSize: 10.5, letterSpacing: 0.3, textAlign: "center" },

    // ── Maturity card ──
    maturityCard: {
      borderRadius: 20, borderWidth: 1, padding: 18,
      shadowColor: "#000", shadowOpacity: 0.05, shadowRadius: 8, shadowOffset: { width: 0, height: 2 },
    },
    maturityRow: { flexDirection: "row", alignItems: "center", gap: 14, marginBottom: 16 },
    maturityCircle: { width: 56, height: 56, borderRadius: 28, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
    maturityNum: { fontSize: 42, fontFamily: "DMSans_800ExtraBold", letterSpacing: -2, lineHeight: 46 },
    maturitySlash: { fontSize: 18, fontFamily: "DMSans_400Regular" },
    maturityBadge: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, marginTop: 6 },
    maturityBadgeText: { fontSize: 11, fontFamily: "DMSans_700Bold" },
    progressTrack: { height: 6, borderRadius: 3, overflow: "hidden", marginBottom: 6 },
    progressFill: { height: "100%", borderRadius: 3 },
    progressLabels: { flexDirection: "row", justifyContent: "space-between" },
    progressLabel: { fontSize: 10.5, letterSpacing: 0.3 },
    divider: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 14, marginBottom: 10 },
    histTitle: { fontSize: 10, fontFamily: "DMSans_700Bold", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 6 },
    histRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7 },
    histDelta: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, minWidth: 42, alignItems: "center" },
    histDeltaText: { fontSize: 12, fontFamily: "DMSans_800ExtraBold" },
    histSig: { flex: 1, fontSize: 11 },
    histScore: { fontSize: 12, fontFamily: "DMSans_600SemiBold" },

    // ── Mentor card ──
    mentorCard: { borderRadius: 20, borderWidth: 1, overflow: "hidden" },
    mentorBand: { flexDirection: "row", gap: 14, alignItems: "center", padding: 16 },
    mentorPhoto: { width: 70, height: 70, borderRadius: 35 },
    mentorEmojiBox: { width: 70, height: 70, borderRadius: 35, alignItems: "center", justifyContent: "center" },
    mentorEmoji: { fontSize: 34 },
    mentorInfo: { flex: 1, gap: 5 },
    mentorName: { fontSize: 17, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3 },
    mentorTitle: { fontSize: 12 },
    mentorBadgeWrap: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
    mentorBadgeText: { fontSize: 10, fontFamily: "DMSans_700Bold" },
    mentorPrinciples: { padding: 14, gap: 8 },
    principlePill: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 },
    principleDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
    principleText: { fontSize: 13, flex: 1, lineHeight: 18 },

    // ── Psychological profile ──
    psyTwoCard: { borderRadius: 20, borderWidth: 1, overflow: "hidden" },
    psyRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
    psyRowIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center" },
    psyRowCat: { fontSize: 10.5, fontFamily: "DMSans_700Bold", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 3 },
    psyRowVal: { fontSize: 15, fontFamily: "DMSans_700Bold" },

    // ── Knowledge level ──
    levelCard: { borderWidth: 1, borderRadius: 20, padding: 12, flexDirection: "row", flexWrap: "wrap", gap: 0 },
    levelOption: { width: "48%", borderWidth: 1.5, borderRadius: 14, padding: 12, marginBottom: 8, alignItems: "flex-start", position: "relative" },
    levelOptLabel: { fontSize: 13, fontFamily: "DMSans_700Bold", marginBottom: 2 },
    levelOptDesc: { fontSize: 11, lineHeight: 15 },

    // ── Referral ──
    referralCard: { borderRadius: 20, borderWidth: 1, overflow: "hidden" },
    referralHeader: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderBottomWidth: StyleSheet.hairlineWidth },
    referralIconBox: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", flexShrink: 0 },
    referralTitle: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.2, marginBottom: 2 },
    referralSub: { fontSize: 12.5, lineHeight: 17 },
    referralStats: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
    referralStat: { flex: 1, alignItems: "center", paddingVertical: 12 },
    referralStatNum: { fontSize: 22, fontFamily: "DMSans_800ExtraBold", marginBottom: 2 },
    referralStatLabel: { fontSize: 10 },
    referralLinkRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
    referralLink: { flex: 1, fontSize: 12, fontFamily: "monospace" },
    referralShareBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 14, paddingVertical: 14 },
    referralShareText: { fontSize: 14, fontFamily: "DMSans_800ExtraBold" },
    referralNote: { fontSize: 10, textAlign: "center", lineHeight: 15 },

    // ── Liked video cards ──
    likedCard: {
      width: 148, borderRadius: 16, borderWidth: 1, overflow: "hidden",
    },
    likedThumb: {
      width: "100%", height: 90, backgroundColor: c.bgRaised, position: "relative",
    },
    likedDuration: {
      position: "absolute", bottom: 6, right: 6,
      backgroundColor: "rgba(0,0,0,0.65)", borderRadius: 6,
      paddingHorizontal: 6, paddingVertical: 2,
    },
    likedDurationText: { color: "#fff", fontSize: 10, fontFamily: "DMSans_700Bold" },
    likedInfo: { padding: 10, gap: 3 },
    likedTitle: { fontSize: 12, fontFamily: "DMSans_700Bold", lineHeight: 16 },
    likedSpeaker: { fontSize: 10 },

    // ── Action buttons ──
    actionBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 14, paddingVertical: 14 },
    actionBtnText: { fontFamily: "DMSans_600SemiBold", fontSize: 14 },
    legalLink: { fontSize: 11.5, fontFamily: "DMSans_500Medium" },
    linkRow: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16, borderRadius: 20, borderWidth: 1 },
    linkTitle: { fontSize: 15.5, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.2 },
    linkSub: { fontSize: 12.5, marginTop: 2 },
    linkCta: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
    linkCtaText: { fontSize: 12.5, fontFamily: "DMSans_800ExtraBold" },

    // ── Modal ──
    modalOverlay: {
      flex: 1, backgroundColor: "rgba(0,0,0,0.82)",
      alignItems: "center", justifyContent: "center",
      gap: 16, paddingHorizontal: 20, paddingVertical: 40,
    },
    modalCloseBtn: {
      position: "absolute", top: 10, right: 10,
      width: 32, height: 32, borderRadius: 16,
      backgroundColor: "rgba(0,0,0,0.55)", borderWidth: 1, borderColor: "rgba(255,255,255,0.2)",
      alignItems: "center", justifyContent: "center", zIndex: 10,
    },
    modalHint: { color: "rgba(255,255,255,0.35)", fontSize: 11, fontFamily: "DMSans_500Medium" },
    modalShareBtn: {
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
      backgroundColor: "#16a34a", borderRadius: 14, paddingVertical: 15, width: 320,
    },
    modalShareText: { color: "white", fontFamily: "DMSans_700Bold", fontSize: 15 },
    plansSectionLabel: { fontSize: 11, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 10, paddingHorizontal: 2 },
  });
}
