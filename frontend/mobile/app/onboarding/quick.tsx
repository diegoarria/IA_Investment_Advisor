import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, KeyboardAvoidingView, Platform, Linking, ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { profileApi, marketApi } from "../../src/lib/api";
import { useTranslation } from "react-i18next";
import { useLanguage } from "../../src/lib/LanguageContext";
import { useAppStore, type UserProfile } from "../../src/lib/profileStore";
import { useSubscriptionStore } from "../../src/lib/subscriptionStore";
import { useChatStore } from "../../src/lib/chatStore";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import EmailImportCard from "../../src/components/EmailImportCard";
import MobileBrokerConnectModal from "../../src/components/MobileBrokerConnectModal";
import PricingModal from "../../src/components/PricingModal";
import {
  ArthurDemoRN, FairValueDemoRN, PortfolioXRayDemoRN, EtfLookThroughDemoRN, AcademyDemoRN,
} from "../../src/components/OnboardingDemos";
import {
  readOnboardingGoal, clearOnboardingGoal, checkOnboardingActivation,
} from "../../src/lib/onboardingAnalytics";
import {
  type OnboardingStepKey, type OnboardingObjective,
  resumeStep, withStepMarked, withOnboardingObjective,
} from "../../src/lib/onboardingProgress";
import { demoTabForGoal, destinationForGoal, type DemoTab } from "../../src/lib/onboardingGoalRouting";
import { loadPersonalDraft, savePersonalDraft, clearPersonalDraft } from "../../src/lib/onboardingPersonalDraft";
import { supabase } from "../../src/lib/supabase";

// 8-step onboarding redesign (2027-01) — mobile mirror of
// frontend/web/src/app/onboarding/quick/page.tsx. Same route every signup
// path already lands a profile-less user on; same persistence layer
// (onboardingProgress.ts) and backend contract (POST /profile,
// PUT /profile, POST /profile/complete-onboarding — the ONLY call that
// starts the 30-day trial). See that file's header comment for the full
// design rationale; kept in lockstep here rather than re-derived.

const TERMS_VERSION = "2027-01-onboarding8-mobile";
const PORTFOLIO_TUTORIAL_VIDEO_URL = "https://youtu.be/IMVv5gdsdh4";

const DOT_STEPS: OnboardingStepKey[] = ["welcome", "personal", "goals", "tools", "demo", "broker", "plan"];

type ExtractedPos = { ticker: string; name: string; shares: number | null; avg_price: number };

// Diego, 2027-01-01 (step 02 production incident) — see the web mirror's
// identical comment for the full rationale: filters out the shapes a
// real backend bug produces (bare platform default, stack trace,
// exception repr) so the user never sees raw technical text, while a
// legitimate translated backend message still displays normally.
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

export default function OnboardingQuickScreen() {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const setProfile = useAppStore((s) => s.setProfile);
  const addPosition = usePortfolioStore((s) => s.addPosition);

  const COUNTRIES = t("onboarding.countries", { returnObjects: true }) as Record<string, string>;

  const [profile, setLocalProfile] = useState<UserProfile | null>(null);
  const [step, setStep] = useState<OnboardingStepKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Fase 4 (2027-01-01): distinguishes *why* a save isn't done yet, so the
  // UI can tell "saving", "retrying after a connection blip", "you need
  // to fix something", and "we're out of retries but kept your data
  // locally" apart instead of one undifferentiated spinner/error pair.
  const [savePhase, setSavePhase] = useState<"idle" | "saving" | "retrying" | "error_transient" | "error_validation">("idle");
  const submittingRef = useRef(false);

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

  // step: broker
  const [brokerChoice, setBrokerChoice] = useState<"yes" | "no" | "later" | null>(null);
  const [brokerModalOpen, setBrokerModalOpen] = useState(false);
  const [screenshotAnalyzing, setScreenshotAnalyzing] = useState(false);
  const [screenshotPreview, setScreenshotPreview] = useState<ExtractedPos[] | null>(null);
  const [screenshotMsg, setScreenshotMsg] = useState("");
  const [connectedCount, setConnectedCount] = useState(0);

  // step: plan
  const [pricingOpen, setPricingOpen] = useState(false);

  const [userId, setUserId] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setUserId(data.user?.id ?? null)).catch(() => setUserId(null));
  }, []);

  useEffect(() => {
    if (userId === undefined) return; // wait for the auth lookup above to resolve first
    profileApi.get()
      .then(async (res) => {
        const p = res.data as UserProfile;
        if (p.onboarding_completed_at) {
          const destination = destinationForGoal(readOnboardingGoal());
          clearOnboardingGoal();
          router.replace(destination as any);
          return;
        }
        setLocalProfile(p);
        // A dropped step-02 submit (network blip, a closed app) must never
        // force retyping everything — fall back to the local draft for
        // whatever the server doesn't already have, never overwrite what it
        // does. Mirror of the web app's mount-effect draft merge.
        const draft = await loadPersonalDraft(userId);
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
  }, [userId]);

  // Autosave the step-02 draft as the user types — `step === null` guards
  // against overwriting a real draft with blank initial state before the
  // mount effect above has finished resolving it.
  useEffect(() => {
    if (step === null) return;
    savePersonalDraft(userId, { name, day, month, year, country, acceptedTerms, acceptedDisclaimer });
  }, [step, userId, name, day, month, year, country, acceptedTerms, acceptedDisclaimer]);

  // Must run on every render, before any early return below — a hook
  // placed after a conditional `return` fires in some renders and not
  // others, which React treats as a hook-order violation (the web
  // mirror of this screen crashed live with this exact bug, 2027-01-01).
  const handlePickScreenshot = useCallback(async () => {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== "granted") return;
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], base64: true, quality: 0.6 });
    if (result.canceled || !result.assets?.length) return;
    const asset = result.assets[0];
    if (!asset.base64) return;
    setScreenshotAnalyzing(true);
    setScreenshotPreview(null);
    setScreenshotMsg("");
    try {
      const res = await marketApi.analyzeScreenshot(asset.base64, asset.mimeType || "image/jpeg");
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

  if (step === null) {
    return (
      <View style={[S.screen, { alignItems: "center", justifyContent: "center" }]}>
        <ActivityIndicator color="#00d47e" />
      </View>
    );
  }

  const birthDateValid = (() => {
    const d = parseInt(day), m = parseInt(month), y = parseInt(year);
    if (!d || !m || !y || y < 1920 || y > new Date().getFullYear()) return false;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return false;
    return Date.now() - dt.getTime() >= 18 * 365.25 * 86_400_000;
  })();
  const birthDateStr = birthDateValid ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : "";
  const canSubmitPersonal = birthDateValid && !!country && acceptedTerms && acceptedDisclaimer && !loading;

  const preRegIntent = readOnboardingGoal();
  const defaultDemoTab = demoTabForGoal(preRegIntent);
  const activeDemoTab = demoTab ?? defaultDemoTab;

  async function savePatch(patch: Record<string, unknown>): Promise<UserProfile | null> {
    try {
      const res = await profileApi.update(patch);
      const merged = res.data as UserProfile;
      setLocalProfile(merged);
      return merged;
    } catch {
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

  function handleWelcomeContinue() {
    goTo("personal");
  }

  // Fase 4 (2027-01-01 incident brief): every message here must reflect
  // what's actually true. "Retrying" only shows once a real attempt has
  // already failed — never invented busywork. The transient-failure copy
  // can honestly say "your data is saved on this device" because the
  // autosave effect above really does persist every field to AsyncStorage
  // on every change, not just here.
  async function handlePersonalSubmit() {
    if (!canSubmitPersonal || submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true); setError(""); setSavePhase("saving");
    const payload: Record<string, unknown> = {
      ...(name.trim() ? { name: name.trim() } : {}),
      birth_date: birthDateStr,
      country,
      mentor: null,
      language,
      terms_accepted_at: new Date().toISOString(),
      terms_version: TERMS_VERSION,
    };
    const attempt = async (n: number): Promise<any> => {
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
      const merged = res.data as UserProfile;
      setLocalProfile(merged);
      setProfile(merged);
      clearPersonalDraft(userId);
      setSavePhase("idle");
      goTo("goals");
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401) {
        // api.ts already clears tokens and router.replace("/") on a real
        // 401/403 — a second, onboarding-specific error here would just
        // be confusing noise on top of that redirect.
        setSavePhase("idle");
        return;
      }
      const wasTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
      if (wasTransient) {
        setError(t("onboarding8.errorTransientKeptLocally"));
        setSavePhase("error_transient");
      } else {
        const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
        const msg = Array.isArray(detail)
          ? detail.map((d: { msg?: string }) => d?.msg ?? String(d)).join(", ")
          : typeof detail === "string" ? detail : null;
        const isValidationShape = Array.isArray(detail) || status === 422 || status === 400;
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

  async function handleGoalsSelect(objective: OnboardingObjective) {
    setLoading(true);
    const patched = await savePatch(withOnboardingObjective(profile, objective));
    setLoading(false);
    if (patched) setProfile(patched);
    goTo("tools");
  }

  function handleToolsContinue() {
    savePatch(withStepMarked(profile, "tools"));
    goTo("demo");
  }

  function handleDemoContinue() {
    savePatch(withStepMarked(profile, "demo"));
    goTo("broker");
  }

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
    if (choice === "yes") return;
    if (choice === "no") {
      savePatch({ ...withStepMarked(profile, "broker"), has_broker: false, has_investments: false }).then((p) => { if (p) setProfile(p); });
    } else {
      savePatch(withStepMarked(profile, "broker")).then((p) => { if (p) setProfile(p); });
    }
    goTo("plan");
  }

  function handlePlanContinue() {
    savePatch(withStepMarked(profile, "plan"));
    goTo("done");
  }

  async function handleFinish() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true); setError(""); setSavePhase("saving");
    // complete-onboarding is idempotent server-side (a no-op once
    // onboarding_completed_at is set — see its docstring), so retrying a
    // transient failure here is safe and never risks a second trial.
    const attempt = async (n: number): Promise<any> => {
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
      const merged = res.data as UserProfile;
      setLocalProfile(merged);
      setProfile(merged);
      useSubscriptionStore.getState().fetchStatus().catch(() => {});

      const genericName = language === "en" ? "Investor" : "Inversor";
      const welcomeMsg = t("onboarding.welcome.messageNoGoal", { name: (profile?.name && profile.name !== genericName ? profile.name : "") || genericName });
      const chat = useChatStore.getState();
      chat.createSession();
      chat.setMessages([{ role: "assistant", content: welcomeMsg, timestamp: Date.now() }]);

      checkOnboardingActivation();
      const goal = readOnboardingGoal();
      const destination = connectedCount > 0 ? "/(tabs)/patrimonio" : destinationForGoal(goal);
      clearOnboardingGoal();
      router.replace(destination as any);
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 401) {
        // api.ts already clears tokens and router.replace("/") on a real
        // 401/403 — no extra local error needed on top of that redirect.
        setSavePhase("idle");
      } else {
        const isTransient = status === undefined || status === 429 || status === 502 || status === 503 || status === 504;
        setError(t("onboarding8.errorGeneric"));
        setSavePhase(isTransient ? "error_transient" : "error_validation");
      }
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  }

  const dotIdx = DOT_STEPS.indexOf(step);
  const dots = dotIdx >= 0 && (
    <View style={{ flexDirection: "row", gap: 6, marginBottom: 20 }}>
      {DOT_STEPS.map((s, i) => (
        <View key={s} style={{ height: 3, flex: 1, borderRadius: 2, backgroundColor: i === dotIdx ? "#00d47e" : i < dotIdx ? "rgba(0,212,126,0.35)" : "#1a1d27" }} />
      ))}
    </View>
  );
  const backButton = dotIdx > 0 && (
    <TouchableOpacity onPress={goBack} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 10 }}>
      <Ionicons name="chevron-back" size={14} color="#9ca3af" />
      <Text style={S.backLink}>{t("onboarding8.back")}</Text>
    </TouchableOpacity>
  );

  const DEMO_TABS: { key: DemoTab; labelKey: string; icon: keyof typeof Ionicons.glyphMap }[] = [
    { key: "arthur", labelKey: "tabArthur", icon: "sparkles" },
    { key: "company", labelKey: "tabCompany", icon: "trending-up" },
    { key: "portfolio", labelKey: "tabPortfolio", icon: "pie-chart-outline" },
    { key: "etf", labelKey: "tabEtf", icon: "bar-chart-outline" },
    { key: "academy", labelKey: "tabAcademy", icon: "school-outline" },
  ];

  return (
    <View style={S.screen}>
      <SafeAreaView style={{ flex: 1 }}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 24, paddingBottom: 48 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {backButton}
            {dots}

            {step === "welcome" && (
              <View style={{ alignItems: "center" }}>
                <View style={S.heroIcon}><Ionicons name="sparkles" size={28} color="#03130b" /></View>
                <Text style={[S.title, { textAlign: "center" }]}>{t("onboarding8.welcome.title")}</Text>
                <Text style={[S.subtitle, { textAlign: "center" }]}>{t("onboarding8.welcome.subtitle")}</Text>
                <View style={{ alignSelf: "stretch", marginTop: 18, marginBottom: 26, gap: 10 }}>
                  {["bullet1", "bullet2", "bullet3"].map((k) => (
                    <View key={k} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9 }}>
                      <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#00d47e", marginTop: 7 }} />
                      <Text style={{ flex: 1, fontSize: 13, color: "#9ca3af", lineHeight: 19 }}>{t(`onboarding8.welcome.${k}`)}</Text>
                    </View>
                  ))}
                </View>
                <TouchableOpacity style={[S.submitBtn, { alignSelf: "stretch" }]} onPress={handleWelcomeContinue} activeOpacity={0.85}>
                  <Text style={S.submitText}>{t("onboarding8.welcome.cta")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={{ paddingVertical: 12 }} onPress={handleWelcomeContinue}>
                  <Text style={{ color: "#4b5563", fontSize: 12, fontFamily: "DMSans_600SemiBold" }}>{t("onboarding8.welcome.skip")}</Text>
                </TouchableOpacity>
              </View>
            )}

            {step === "personal" && (
              <>
                <Text style={S.title}>{t("onboarding8.personal.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.personal.subtitle")}</Text>

                <View style={{ marginTop: 24 }}>
                  <Text style={S.label}>{t("onboarding8.personal.nameLabel")}</Text>
                  <TextInput
                    style={S.input} value={name} onChangeText={setName}
                    placeholder={t("onboarding8.personal.namePlaceholder")} placeholderTextColor="#374151" autoCapitalize="words"
                  />
                </View>

                <View style={{ marginTop: 20 }}>
                  <Text style={S.label}>{t("onboarding8.personal.birthDateLabel")}</Text>
                  <View style={{ flexDirection: "row", gap: 10 }}>
                    <TextInput style={[S.input, { flex: 1, textAlign: "center" }]} value={day}
                               onChangeText={(v) => setDay(v.replace(/[^0-9]/g, "").slice(0, 2))}
                               placeholder="DD" placeholderTextColor="#374151" keyboardType="numeric" maxLength={2} />
                    <TextInput style={[S.input, { flex: 1, textAlign: "center" }]} value={month}
                               onChangeText={(v) => setMonth(v.replace(/[^0-9]/g, "").slice(0, 2))}
                               placeholder="MM" placeholderTextColor="#374151" keyboardType="numeric" maxLength={2} />
                    <TextInput style={[S.input, { flex: 1.3, textAlign: "center" }]} value={year}
                               onChangeText={(v) => setYear(v.replace(/[^0-9]/g, "").slice(0, 4))}
                               placeholder="AAAA" placeholderTextColor="#374151" keyboardType="numeric" maxLength={4} />
                  </View>
                  <Text style={S.hint}>{t("onboarding8.personal.birthDateHint")}</Text>
                </View>

                <View style={{ marginTop: 20 }}>
                  <Text style={S.label}>{t("onboarding8.personal.countryLabel")}</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    {Object.entries(COUNTRIES).map(([code, label]) => (
                      <TouchableOpacity key={code} onPress={() => setCountry(code)}
                                         style={[S.countryPill, country === code && S.countryPillActive]}>
                        <Text style={[S.countryPillText, country === code && { color: "#03130b" }]}>{label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                <TouchableOpacity style={[S.checkRow, { marginTop: 22 }]} onPress={() => setAcceptedTerms((v) => !v)} activeOpacity={0.7}>
                  <View style={[S.checkbox, acceptedTerms && { borderColor: "#00d47e", backgroundColor: "#00d47e" }]}>
                    {acceptedTerms && <Ionicons name="checkmark" size={12} color="white" />}
                  </View>
                  <Text style={S.checkLabel}>
                    {t("onboarding.step9.termsPrefix")}{" "}
                    <Text style={{ color: "#00d47e", textDecorationLine: "underline" }}
                          onPress={(e) => { e.stopPropagation(); Linking.openURL("https://nuvosai.com/terms"); }}>
                      {t("onboarding.step9.termsOfUse")}
                    </Text>
                    {" "}{t("onboarding.step9.and")}{" "}
                    <Text style={{ color: "#00d47e", textDecorationLine: "underline" }}
                          onPress={(e) => { e.stopPropagation(); Linking.openURL("https://nuvosai.com/privacy"); }}>
                      {t("onboarding.step9.privacyPolicy")}
                    </Text>.
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity style={[S.checkRow, { marginTop: 14 }]} onPress={() => setAcceptedDisclaimer((v) => !v)} activeOpacity={0.7}>
                  <View style={[S.checkbox, acceptedDisclaimer && { borderColor: "#00d47e", backgroundColor: "#00d47e" }]}>
                    {acceptedDisclaimer && <Ionicons name="checkmark" size={12} color="white" />}
                  </View>
                  <Text style={S.checkLabel}>
                    {t("onboarding.step9.understandPrefix")}{" "}
                    <Text style={{ color: "#fff", fontFamily: "DMSans_700Bold" }}>{t("onboarding.step9.understandBold")}</Text>.
                    {" "}{t("onboarding.step9.understandSuffix")}
                  </Text>
                </TouchableOpacity>

                {savePhase === "retrying" && (
                  <View style={[S.errorBox, { backgroundColor: "rgba(245,158,11,0.08)", borderColor: "rgba(245,158,11,0.25)" }]}>
                    <Text style={{ color: "#fbbf24", fontSize: 13 }}>{t("onboarding8.retrying")}</Text>
                  </View>
                )}
                {error && <View style={S.errorBox}><Text style={{ color: "#f87171", fontSize: 13 }}>{error}</Text></View>}

                <TouchableOpacity style={[S.submitBtn, !canSubmitPersonal && S.submitBtnDisabled]}
                                   onPress={handlePersonalSubmit} disabled={!canSubmitPersonal} activeOpacity={0.85}>
                  {loading
                    ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><ActivityIndicator color="#000" /><Text style={S.submitText}>{t("onboarding8.saving")}</Text></View>
                    : <Text style={S.submitText}>{t("onboarding8.personal.continueButton")}</Text>}
                </TouchableOpacity>
              </>
            )}

            {step === "goals" && (
              <>
                <Text style={S.title}>{t("onboarding8.goals.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.goals.subtitle")}</Text>
                <View style={{ marginTop: 20, gap: 10 }}>
                  {([
                    ["learn_analyze", "learnAnalyze", "learnAnalyzeHint"],
                    ["improve_decisions", "improveDecisions", "improveDecisionsHint"],
                    ["deepen_knowledge", "deepenKnowledge", "deepenKnowledgeHint"],
                  ] as const).map(([key, labelKey, hintKey]) => (
                    <TouchableOpacity key={key} style={S.choiceCard} activeOpacity={0.8} disabled={loading}
                                       onPress={() => handleGoalsSelect(key)}>
                      <Text style={S.choiceTitle}>{t(`onboarding8.goals.${labelKey}`)}</Text>
                      <Text style={S.choiceHint}>{t(`onboarding8.goals.${hintKey}`)}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </>
            )}

            {step === "tools" && (
              <>
                <Text style={S.title}>{t("onboarding8.tools.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.tools.subtitle")}</Text>
                <View style={{ marginTop: 20, flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                  {([
                    ["sparkles", "arthur", "arthurHint", "#a78bfa"],
                    ["radio-outline", "radar", "radarHint", "#60a5fa"],
                    ["school-outline", "academy", "academyHint", "#f59e0b"],
                    ["list-outline", "lists", "listsHint", "#00d47e"],
                  ] as const).map(([icon, labelKey, hintKey, color]) => (
                    <View key={labelKey} style={[S.choiceCard, { width: "47%" }]}>
                      <Ionicons name={icon} size={20} color={color} style={{ marginBottom: 8 }} />
                      <Text style={S.choiceTitle}>{t(`onboarding8.tools.${labelKey}`)}</Text>
                      <Text style={[S.choiceHint, { lineHeight: 16 }]}>{t(`onboarding8.tools.${hintKey}`)}</Text>
                    </View>
                  ))}
                </View>
                <TouchableOpacity style={S.submitBtn} onPress={handleToolsContinue} activeOpacity={0.85}>
                  <Text style={S.submitText}>{t("onboarding8.tools.continueButton")}</Text>
                </TouchableOpacity>
              </>
            )}

            {step === "demo" && (
              <>
                <Text style={S.title}>{t("onboarding8.demo.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.demo.subtitle")}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 18, marginBottom: 16 }} contentContainerStyle={{ gap: 8 }}>
                  {DEMO_TABS.map(({ key, labelKey, icon }) => (
                    <TouchableOpacity key={key} onPress={() => setDemoTab(key)}
                                       style={[S.demoTab, activeDemoTab === key && S.demoTabActive]}>
                      <Ionicons name={icon} size={14} color={activeDemoTab === key ? "#00d47e" : "#9ca3af"} />
                      <Text style={[S.demoTabText, activeDemoTab === key && { color: "#00d47e" }]}>{t(`onboarding8.demo.${labelKey}`)}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                <View style={S.demoCard}>
                  {activeDemoTab === "arthur" && <ArthurDemoRN t={t} />}
                  {activeDemoTab === "company" && <FairValueDemoRN t={t} />}
                  {activeDemoTab === "portfolio" && <PortfolioXRayDemoRN t={t} />}
                  {activeDemoTab === "etf" && <EtfLookThroughDemoRN t={t} />}
                  {activeDemoTab === "academy" && <AcademyDemoRN t={t} />}
                </View>
                <TouchableOpacity style={S.submitBtn} onPress={handleDemoContinue} activeOpacity={0.85}>
                  <Text style={S.submitText}>{t("onboarding8.demo.continueButton")}</Text>
                </TouchableOpacity>
              </>
            )}

            {step === "broker" && (
              <>
                {brokerChoice === "yes" && (
                  <TouchableOpacity onPress={() => setBrokerChoice(null)}>
                    <Text style={S.backLink}>{t("onboarding8.back")}</Text>
                  </TouchableOpacity>
                )}
                <Text style={S.title}>{t("onboarding8.broker.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.broker.subtitle")}</Text>

                {brokerChoice !== "yes" && (
                  <View style={{ marginTop: 20, gap: 10 }}>
                    <TouchableOpacity style={S.choiceCard} activeOpacity={0.8} onPress={() => handleBrokerChoice("yes")}>
                      <Text style={S.choiceTitle}>{t("onboarding8.broker.yes")}</Text>
                      <Text style={S.choiceHint}>{t("onboarding8.broker.yesHint")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={S.choiceCard} activeOpacity={0.8} onPress={() => handleBrokerChoice("no")}>
                      <Text style={S.choiceTitle}>{t("onboarding8.broker.no")}</Text>
                      <Text style={S.choiceHint}>{t("onboarding8.broker.noHint")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={S.choiceCard} activeOpacity={0.8} onPress={() => handleBrokerChoice("later")}>
                      <Text style={S.choiceTitle}>{t("onboarding8.broker.later")}</Text>
                      <Text style={S.choiceHint}>{t("onboarding8.broker.laterHint")}</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {brokerChoice === "yes" && (
                  <>
                    {connectedCount > 0 && (
                      <View style={S.importedBox}>
                        <Text style={{ color: "#00d47e", fontSize: 13, fontFamily: "DMSans_700Bold" }}>
                          ✓ {t("onboardingQuick.importedCount", { count: connectedCount })}
                        </Text>
                      </View>
                    )}
                    {screenshotPreview ? (
                      <View style={[S.legalBox, { marginTop: 18, borderColor: "#1a1d27", backgroundColor: "#111318" }]}>
                        <Text style={{ color: "#fff", fontFamily: "DMSans_700Bold", fontSize: 13, marginBottom: 10 }}>
                          {t("onboardingQuick.importFoundCount", { count: screenshotPreview.length })}
                        </Text>
                        {screenshotPreview.map((p, i) => (
                          <View key={`${p.ticker}-${i}`} style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                            <Text style={{ color: "#fff", fontSize: 13 }}>{p.ticker} · {p.shares ?? "?"} acc.</Text>
                            <Text style={{ color: "#9ca3af", fontSize: 13 }}>${(p.avg_price || 0).toFixed(2)}</Text>
                          </View>
                        ))}
                        <TouchableOpacity style={[S.submitBtn, { marginTop: 10 }]} onPress={confirmImportedPositions} activeOpacity={0.85}>
                          <Text style={S.submitText}>{t("onboardingQuick.confirmImport", { count: screenshotPreview.length })}</Text>
                        </TouchableOpacity>
                      </View>
                    ) : (
                      <>
                        <TouchableOpacity style={[S.submitBtn, { marginTop: 18, flexDirection: "row", justifyContent: "center", gap: 8 }]}
                                           onPress={handlePickScreenshot} disabled={screenshotAnalyzing} activeOpacity={0.85}>
                          {screenshotAnalyzing ? <ActivityIndicator color="#000" /> : (
                            <>
                              <Ionicons name="cloud-upload-outline" size={18} color="#000" />
                              <Text style={S.submitText}>{t("portfolio.buttons.importScreenshot")}</Text>
                            </>
                          )}
                        </TouchableOpacity>
                        {screenshotMsg && <Text style={{ color: "#f87171", fontSize: 12, marginTop: 8 }}>{screenshotMsg}</Text>}
                        <TouchableOpacity style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 14, marginBottom: 18 }}
                                           onPress={() => Linking.openURL(PORTFOLIO_TUTORIAL_VIDEO_URL)} activeOpacity={0.7}>
                          <Ionicons name="play-circle-outline" size={16} color="#00d47e" />
                          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: "#00d47e" }}>{t("portfolio.buttons.watchTutorial")}</Text>
                        </TouchableOpacity>
                        <EmailImportCard />
                        <Text style={S.orLabel}>{t("onboardingQuick.orConnectDirect")}</Text>
                        <TouchableOpacity style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 13, borderRadius: 16, backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27" }}
                                           onPress={() => setBrokerModalOpen(true)} activeOpacity={0.8}>
                          <Text style={{ fontSize: 16 }}>🔗</Text>
                          <Text style={{ fontSize: 13, fontFamily: "DMSans_700Bold", color: "#fff" }}>{t("portfolio.buttons.connectBroker")}</Text>
                        </TouchableOpacity>
                      </>
                    )}
                    <TouchableOpacity style={{ paddingVertical: 14, alignItems: "center" }} onPress={() => finishBrokerStep(connectedCount > 0)}>
                      <Text style={{ color: "#4b5563", fontSize: 12, fontFamily: "DMSans_600SemiBold" }}>{t("onboardingQuick.skipForNow")}</Text>
                    </TouchableOpacity>
                  </>
                )}
              </>
            )}

            {step === "plan" && (
              <>
                <Text style={S.title}>{t("onboarding8.plan.title")}</Text>
                <Text style={S.subtitle}>{t("onboarding8.plan.subtitle")}</Text>
                <View style={{ flexDirection: "row", gap: 10, marginTop: 20 }}>
                  <View style={[S.planCard, { flex: 1 }]}>
                    <Text style={S.planCardTitle}>{t("onboarding8.plan.freeTitle")}</Text>
                    <Text style={S.planCardBullet}>{t("onboarding8.plan.freeBullet1")}</Text>
                    <Text style={S.planCardBullet}>{t("onboarding8.plan.freeBullet2")}</Text>
                  </View>
                  <View style={[S.planCard, S.planCardPremium, { flex: 1 }]}>
                    <Text style={[S.planCardTitle, { color: "#00d47e" }]}>{t("onboarding8.plan.premiumTitle")}</Text>
                    <Text style={[S.planCardBullet, { color: "#d1d5db" }]}>{t("onboarding8.plan.premiumBullet1")}</Text>
                    <Text style={[S.planCardBullet, { color: "#d1d5db" }]}>{t("onboarding8.plan.premiumBullet2")}</Text>
                    <Text style={[S.planCardBullet, { color: "#00d47e", fontFamily: "DMSans_700Bold" }]}>{t("onboarding8.plan.premiumBullet3")}</Text>
                  </View>
                </View>
                <Text style={{ color: "#4b5563", fontSize: 12, lineHeight: 18, marginTop: 16, marginBottom: 8 }}>{t("onboarding8.plan.trialNote")}</Text>
                <TouchableOpacity style={S.submitBtn} onPress={handlePlanContinue} activeOpacity={0.85}>
                  <Text style={S.submitText}>{t("onboarding8.plan.continueFree")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={{ paddingVertical: 12, alignItems: "center" }} onPress={() => setPricingOpen(true)}>
                  <Text style={{ color: "#00d47e", fontSize: 12, fontFamily: "DMSans_700Bold" }}>{t("onboarding8.plan.viewPlans")}</Text>
                </TouchableOpacity>
              </>
            )}

            {step === "done" && (
              <View style={{ alignItems: "center" }}>
                <View style={S.heroIcon}><Ionicons name="sparkles" size={28} color="#03130b" /></View>
                <Text style={[S.title, { textAlign: "center" }]}>
                  {t("onboarding8.done.title", { name: name.trim() || (language === "en" ? "Investor" : "Inversor") })}
                </Text>
                <Text style={[S.subtitle, { textAlign: "center", marginBottom: 26 }]}>{t("onboarding8.done.subtitle")}</Text>
                {savePhase === "retrying" && (
                  <View style={[S.errorBox, { alignSelf: "stretch", backgroundColor: "rgba(245,158,11,0.08)", borderColor: "rgba(245,158,11,0.25)" }]}>
                    <Text style={{ color: "#fbbf24", fontSize: 13 }}>{t("onboarding8.retrying")}</Text>
                  </View>
                )}
                {error && <View style={[S.errorBox, { alignSelf: "stretch" }]}><Text style={{ color: "#f87171", fontSize: 13 }}>{error}</Text></View>}
                <TouchableOpacity style={[S.submitBtn, { alignSelf: "stretch" }]} onPress={handleFinish} disabled={loading} activeOpacity={0.85}>
                  {loading
                    ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><ActivityIndicator color="#000" /><Text style={S.submitText}>{t("onboarding8.saving")}</Text></View>
                    : <Text style={S.submitText}>{t("onboarding8.done.cta")}</Text>}
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>

      <MobileBrokerConnectModal
        visible={brokerModalOpen}
        onClose={() => setBrokerModalOpen(false)}
        onPositionsImported={(positions) => {
          positions.forEach((p) => {
            if (p.shares > 0) addPosition({ ticker: p.ticker, name: p.name, shares: p.shares, avgPrice: p.avgPrice });
          });
          setConnectedCount((c) => c + positions.length);
          setBrokerModalOpen(false);
        }}
      />

      <PricingModal visible={pricingOpen} onClose={() => setPricingOpen(false)} />
    </View>
  );
}

const S = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#0a0d12" },
  title: { fontSize: 26, fontFamily: "DMSans_800ExtraBold", color: "#fff", letterSpacing: -0.6, lineHeight: 32, marginBottom: 8 },
  subtitle: { fontSize: 14, color: "#6b7280", lineHeight: 21 },
  label: { color: "#9ca3af", fontSize: 13, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.2, marginBottom: 9 },
  hint: { color: "#4b5563", fontSize: 11, marginTop: 6, lineHeight: 16 },
  backLink: { color: "#9ca3af", fontSize: 12, fontFamily: "DMSans_700Bold", marginBottom: 14 },
  orLabel: { color: "#4b5563", fontSize: 11, fontFamily: "DMSans_700Bold", letterSpacing: 0.5, textTransform: "uppercase", marginTop: 18, marginBottom: 10 },
  input: {
    backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27",
    borderRadius: 14, paddingHorizontal: 18, paddingVertical: 16,
    color: "#fff", fontSize: 16,
  },
  choiceCard: {
    backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27",
    borderRadius: 16, padding: 16,
  },
  choiceTitle: { color: "#fff", fontSize: 14, fontFamily: "DMSans_700Bold" },
  choiceHint: { color: "#9ca3af", fontSize: 12, marginTop: 3 },
  countryPill: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20,
    backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27",
  },
  countryPillActive: { backgroundColor: "#00d47e", borderColor: "#00d47e" },
  countryPillText: { color: "#9ca3af", fontSize: 12, fontFamily: "DMSans_600SemiBold" },
  importedBox: {
    marginTop: 14, borderWidth: 1, borderColor: "rgba(0,212,126,0.25)",
    backgroundColor: "rgba(0,212,126,0.08)", borderRadius: 14, padding: 12,
  },
  legalBox: { borderWidth: 1, borderColor: "rgba(245,158,11,0.3)", backgroundColor: "rgba(245,158,11,0.06)", borderRadius: 16, padding: 18 },
  checkRow: { flexDirection: "row", alignItems: "flex-start", gap: 14 },
  checkbox: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: "#2a2d3a",
    alignItems: "center", justifyContent: "center", marginTop: 1, flexShrink: 0,
  },
  checkLabel: { flex: 1, fontSize: 13, color: "#9ca3af", lineHeight: 20 },
  errorBox: { marginTop: 16, borderWidth: 1, borderColor: "rgba(239,68,68,0.3)", backgroundColor: "rgba(239,68,68,0.08)", borderRadius: 14, padding: 14 },
  submitBtn: {
    marginTop: 24, backgroundColor: "#00d47e", borderRadius: 16,
    paddingVertical: 17, alignItems: "center", justifyContent: "center",
    shadowColor: "#00d47e", shadowOpacity: 0.28, shadowRadius: 16, shadowOffset: { width: 0, height: 5 }, elevation: 8,
  },
  submitBtnDisabled: { opacity: 0.35 },
  submitText: { color: "#000", fontFamily: "DMSans_800ExtraBold", fontSize: 16, letterSpacing: 0.1 },
  heroIcon: {
    width: 56, height: 56, borderRadius: 18, backgroundColor: "#00d47e",
    alignItems: "center", justifyContent: "center", marginBottom: 16,
  },
  demoTab: {
    flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 9,
    borderRadius: 12, backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27",
  },
  demoTabActive: { backgroundColor: "rgba(0,212,126,0.12)", borderColor: "#00d47e" },
  demoTabText: { color: "#9ca3af", fontSize: 12, fontFamily: "DMSans_700Bold" },
  demoCard: { backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27", borderRadius: 18, padding: 16, marginBottom: 8 },
  planCard: { backgroundColor: "#111318", borderWidth: 1, borderColor: "#1a1d27", borderRadius: 16, padding: 14, gap: 4 },
  planCardPremium: { backgroundColor: "rgba(0,212,126,0.08)", borderColor: "#00d47e" },
  planCardTitle: { color: "#fff", fontSize: 14, fontFamily: "DMSans_800ExtraBold", marginBottom: 4 },
  planCardBullet: { color: "#9ca3af", fontSize: 11, lineHeight: 16 },
});
