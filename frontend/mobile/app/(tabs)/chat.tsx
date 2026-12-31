import React, { useState, useRef, useEffect, useMemo } from "react";
import { useLocalSearchParams, router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import {
  useAudioRecorder, RecordingPresets, requestRecordingPermissionsAsync,
  setAudioModeAsync, createAudioPlayer, type AudioPlayer,
} from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import {
  View, Text, TextInput, TouchableOpacity, FlatList, ScrollView,
  StyleSheet, KeyboardAvoidingView, Platform, Image, Animated, Alert, Modal, AppState,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import Markdown from "react-native-markdown-display";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useLanguage } from "../../src/lib/LanguageContext";
import { chatApi, marketApi, decisionsApi, importsApi } from "../../src/lib/api";
import { posthog } from "../../src/config/posthog";
import { useTheme, Colors } from "../../src/lib/ThemeContext";
import { useAppStore, RISK_CONFIG, getAge } from "../../src/lib/profileStore";
import { getUserLevel, getLevelLabel, LEVEL_COLOR } from "../../src/lib/userLevel";
import { useChatStore, Message, BehavioralDiagnosis } from "../../src/lib/chatStore";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { useSubscriptionStore, msgsRemaining, resetMinutes, FREE_MSG_LIMIT, hasPremiumAccess } from "../../src/lib/subscriptionStore";
import PaywallModal from "../../src/components/PaywallModal";
import UsageMeterCard from "../../src/components/UsageMeterCard";
import UpsellModal from "../../src/components/UpsellModal";
import { useUpsellStore } from "../../src/lib/upsellStore";
import StockChart from "../../src/components/StockChart";
import FirstActionModal from "../../src/components/FirstActionModal";
import VoiceCallModal from "../../src/components/VoiceCallModal";
import TutorialModal from "../../src/components/TutorialModal";
import { getMentorInfo } from "../../src/lib/mentorData";

function TypingIndicator({ color }: { color: string }) {
  const d1 = useRef(new Animated.Value(0)).current;
  const d2 = useRef(new Animated.Value(0)).current;
  const d3 = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = (dot: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(dot, { toValue: -6, duration: 290, useNativeDriver: true }),
          Animated.timing(dot, { toValue: 0,  duration: 290, useNativeDriver: true }),
          Animated.delay(400 - delay),
        ])
      );
    const a1 = anim(d1, 0);
    const a2 = anim(d2, 180);
    const a3 = anim(d3, 360);
    a1.start(); a2.start(); a3.start();
    return () => { a1.stop(); a2.stop(); a3.stop(); };
  }, []);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 2 }}>
      {([d1, d2, d3] as Animated.Value[]).map((dot, i) => (
        <Animated.View
          key={i}
          style={{
            width: 9, height: 9, borderRadius: 5,
            backgroundColor: color,
            transform: [{ translateY: dot }],
          }}
        />
      ))}
    </View>
  );
}

// Soft breathing halo behind Arthur's photo (redesign 2026-09-28).
function PulseHalo({ size, color }: { size: number; color: string }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 1800, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 1800, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, []);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute", width: size, height: size, borderRadius: size / 2, backgroundColor: color,
        opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.18, 0.4] }),
        transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.08] }) }],
      }}
    />
  );
}

const SUGGESTION_ICONS = ["pie-chart-outline", "trending-up-outline", "bulb-outline", "shield-checkmark-outline", "compass-outline", "chatbubbles-outline"] as const;

const MENTOR_PHOTOS: Record<string, number> = {
  "Warren Buffett": require("../../assets/images/mentors/warren_buffett.jpg"),
  "Ray Dalio":      require("../../assets/images/mentors/ray_dalio.jpg"),
  "Bill Ackman":    require("../../assets/images/mentors/bill_ackman.jpg"),
};
const ARTHUR_PHOTO = require("../../assets/images/mentors/arthur.jpg");

function getSuggestionsDefault(t: TFunction): string[] {
  return t("chat.suggestionsDefault", { returnObjects: true }) as string[];
}

function getSuggestionsByLevel(t: TFunction): Record<string, string[]> {
  return t("chat.suggestionsByLevel", { returnObjects: true }) as Record<string, string[]>;
}

function getSuggestionsByObjective(t: TFunction): Record<string, string[]> {
  return t("chat.suggestionsByObjective", { returnObjects: true }) as Record<string, string[]>;
}

function getObjectiveGreeting(t: TFunction): Record<string, string> {
  return t("chat.objectiveGreeting", { returnObjects: true }) as Record<string, string>;
}

export default function ChatScreen() {
  const insets = useSafeAreaInsets();
  const headerHeight = insets.top + 104;
  const { ctx, msg: msgParam, autosend, arthur: arthurParam } = useLocalSearchParams<{ ctx?: string; msg?: string; autosend?: string; arthur?: string }>();
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { language } = useLanguage();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const markdownStyles = useMemo(() => makeMarkdownStyles(colors), [colors]);
  const markdownRules = useMemo(() => ({
    table: (node: any, children: React.ReactNode[]) => (
      <ScrollView
        key={node.key}
        horizontal
        showsHorizontalScrollIndicator={false}
        bounces={false}
        style={{ marginVertical: 8 }}
      >
        <View style={{
          borderWidth: 1, borderColor: colors.border,
          borderRadius: 10, overflow: "hidden" as const,
        }}>
          {children}
        </View>
      </ScrollView>
    ),
  }), [colors]);
  const profile = useAppStore((s) => s.profile);
  const maturityScore = useAppStore((s) => s.maturityScore);
  const updateMaturity = useAppStore((s) => s.updateMaturity);
  const hasSeenTutorial = useAppStore((s) => s.hasSeenTutorial);
  const markTutorialSeen = useAppStore((s) => s.markTutorialSeen);
  const riskCfg = profile?.risk_tolerance ? RISK_CONFIG[profile.risk_tolerance] : null;
  const pct = riskCfg ? Math.round(riskCfg.pct * 100) : 0;
  const mentor = getMentorInfo(profile?.mentor);
  const mentorPhoto = mentor ? MENTOR_PHOTOS[mentor.id] : null;

  const { currentId, currentMessages, setMessages, createSession, resumeOrCreateSession, currentDiagnosis, setDiagnosis, restoreFromServer, sessions, syncSessionMessages } = useChatStore();
  const messages = currentMessages();
  const diagnosis = currentDiagnosis();
  const positions = usePortfolioStore((s) => s.positions);
  // Distinct holdings, not purchase lots — buying more of a ticker you
  // already own shouldn't inflate this count.
  const distinctPositionsCount = useMemo(() => new Set(positions.map((p) => p.ticker)).size, [positions]);
  // Arthur's opening message + starter questions depend on where the user
  // is (Diego, 2026-09-28): no profile yet / no portfolio / portfolio /
  // advanced (many positions, or advanced level with a portfolio).
  const welcomeSegment: "guest" | "starter" | "portfolio" | "advanced" =
    !profile ? "guest"
    : distinctPositionsCount === 0 ? "starter"
    : distinctPositionsCount >= 8 || (getUserLevel(profile) === "avanzado" && distinctPositionsCount >= 3) ? "advanced"
    : "portfolio";

  const subStore = useSubscriptionStore();
  const { activeOffer, userTier: upsellTier, prices: upsellPrices, triggerSource: upsellSource, trigger: upsellTrigger, dismiss: upsellDismiss } = useUpsellStore();
  const subTier = subStore.tier;
  const fetchSubStatus = subStore.fetchStatus;
  const incrementMsgCount = subStore.incrementMsgCount;
  const remaining = msgsRemaining({ tier: subTier, msgCount: subStore.msgCount, msgWindowStart: subStore.msgWindowStart });
  const isPremiumAccess = hasPremiumAccess(subStore);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [pendingImages, setPendingImages] = useState<Array<{ data: string; type: string; uri: string }>>([]);
  const [tutorialVisible, setTutorialVisible] = useState(false);
  const [lastTicker, setLastTicker] = useState<string | null>(null);
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [paywallVisible, setPaywallVisible] = useState(false);
  const [paywallReason, setPaywallReason] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [playingIdx, setPlayingIdx] = useState<number | null>(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [showRecordingModal, setShowRecordingModal] = useState(false);
  const [recordingSecs, setRecordingSecs] = useState(0);
  const [showCallModal, setShowCallModal] = useState(false);
  // expo-audio (SDK 57 migration, 2026-09-13, replacing expo-av — Expo Go
  // no longer ships expo-av's native module) — the recorder is a single
  // long-lived instance created via the hook (expo-audio has no imperative
  // recorder constructor), reused across record sessions via
  // prepareToRecordAsync()/record()/stop() instead of creating a new one
  // each time like the old Audio.Recording.createAsync() did.
  const recorder = useAudioRecorder({ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true });
  const soundRef = useRef<AudioPlayer | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const meteringRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const waveAnimValues = useRef<Animated.Value[]>(
    Array.from({ length: 24 }, () => new Animated.Value(0.12))
  ).current;
  const voiceInputRef = useRef(false); // true while a voice-originated message is in flight
  const listRef = useRef<FlatList>(null);
  const cancelRef = useRef({ cancelled: false });
  const stoppingRecordingRef = useRef(false);
  const inputRef = useRef<TextInput>(null);
  const isAtBottom = useRef(true);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [notificationContext, setNotificationContext] = useState<string | null>(null);
  const [pendingActions, setPendingActions] = useState<Array<{ type: string; label: string; data: Record<string, unknown> }> | null>(null);
  const [committedActions, setCommittedActions] = useState<Set<number>>(new Set());

  // Handle notification deep-link params
  useEffect(() => {
    if (ctx) setNotificationContext(decodeURIComponent(ctx));
    if (msgParam) setInput(decodeURIComponent(msgParam));
  }, [ctx, msgParam]);

  // Cross-device sync
  const syncCursorRef = useRef<string | null>(null);
  const localFingerprintsRef = useRef<Set<string>>(new Set());
  const fp = (role: string, content: string) => `${role}:${content.slice(0, 60)}`;

  // Arthur proactivo (2026-09-29): if Arthur started a conversation the user
  // hasn't seen (or a push deep-linked one via ?arthur=), open it — with its
  // suggested follow-ups as chips — instead of an empty chat.
  const openProactive = async (explicitSid?: string) => {
    try {
      let sid = explicitSid;
      let actions: any[] = [];
      let threadId: string | null = null;
      let message: string | null = null;
      if (sid) {
        const r = await chatApi.proactiveActions(sid);
        actions = r.data?.actions ?? [];
      } else {
        const r = await chatApi.proactivePending();
        const th = r.data?.thread;
        if (!th) return;
        sid = th.session_id; actions = th.actions ?? []; threadId = th.id; message = th.message;
      }
      if (!sid) return;
      if (!useChatStore.getState().sessions.find((x) => x.id === sid)) await restoreFromServer();
      if (!useChatStore.getState().sessions.find((x) => x.id === sid) && message) {
        syncSessionMessages(sid, [{ role: "assistant", content: message, timestamp: Date.now() }]);
      }
      if (message) localFingerprintsRef.current.add(fp("assistant", message));
      useChatStore.getState().loadSession(sid);
      if (actions.length) { setPendingActions(actions); setCommittedActions(new Set()); }
      chatApi.proactiveOpened({ thread_id: threadId, session_id: sid }).catch(() => {});
    } catch {}
  };
  const openProactiveRef = useRef(openProactive);
  openProactiveRef.current = openProactive;
  useEffect(() => {
    if (arthurParam) openProactiveRef.current(String(arthurParam));
  }, [arthurParam]);

  // On first load: restore history from server then resume the last session —
  // only start a fresh one once it's expired (CHAT_SESSION_TTL_MS since the last
  // message). Same resume-or-expire check when the app returns from background.
  useEffect(() => {
    const appStateRef = { current: AppState.currentState };
    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (appStateRef.current.match(/inactive|background/) && nextState === "active") {
        resumeOrCreateSession();
        openProactiveRef.current();
      }
      appStateRef.current = nextState;
    });

    const init = async () => {
      await restoreFromServer();
      resumeOrCreateSession();
      await openProactiveRef.current(arthurParam ? String(arthurParam) : undefined);
      try {
        const res = await chatApi.getHistory();
        const msgs: { created_at?: string }[] = res.data?.messages ?? [];
        syncCursorRef.current = msgs[msgs.length - 1]?.created_at ?? new Date().toISOString();
      } catch {
        syncCursorRef.current = new Date().toISOString();
      }
    };
    init();

    const poll = setInterval(async () => {
      if (!syncCursorRef.current) return;
      try {
        const res = await chatApi.getHistory(syncCursorRef.current);
        const newMsgs: { role: string; content: string; created_at?: string; session_id?: string | null }[] = res.data?.messages ?? [];
        if (newMsgs.length === 0) return;
        const foreign = newMsgs.filter((m) => !localFingerprintsRef.current.has(fp(m.role, m.content)));
        if (foreign.length > 0) {
          const bySession = new Map<string, typeof foreign>();
          for (const m of foreign) {
            const sid = m.session_id ?? "__legacy__";
            if (!bySession.has(sid)) bySession.set(sid, []);
            bySession.get(sid)!.push(m);
          }
          for (const [sid, msgs] of bySession) {
            const chatMsgs: Message[] = msgs.map((m) => ({ role: m.role as "user" | "assistant", content: m.content, timestamp: Date.now() }));
            if (sid === "__legacy__") {
              const current = useChatStore.getState().currentMessages();
              setMessages([...current, ...chatMsgs]);
            } else {
              syncSessionMessages(sid, chatMsgs);
            }
          }
        }
        syncCursorRef.current = newMsgs[newMsgs.length - 1].created_at ?? syncCursorRef.current;
      } catch {}
    }, 8000);

    return () => { clearInterval(poll); appStateSub.remove(); };
  }, []);

  // Refresh subscription status on mount
  useEffect(() => { fetchSubStatus(); }, []);
  useEffect(() => {
    if (!hasSeenTutorial) setTimeout(() => setTutorialVisible(true), 1000);
  }, []);

  // Fetch live prices for portfolio positions
  useEffect(() => {
    if (positions.length === 0) return;
    const tickers = positions.map((p) => p.ticker);
    marketApi.getPrices(tickers)
      .then((res) => {
        const prices: Record<string, number> = {};
        for (const item of res.data?.prices ?? []) {
          if (item.ticker && item.price) prices[item.ticker] = item.price;
        }
        setLivePrices(prices);
      })
      .catch(() => {});
  }, [positions.length]);

  const handleNewChat = () => {
    if (streaming) return;
    createSession();
    setInput("");
  };

  const buildProfileContext = () => {
    if (!profile) return null;
    const riskLabel = riskCfg ? riskCfg.label : "";
    const qa = profile.quiz_answers;
    const q1Labels = { A: "vende ante caídas (reactivo conservador)", B: "espera sin actuar (pasivo)", C: "analiza fundamentos y mantiene (racional)", D: "compra más en caídas (inversor de valor)" };
    const q2Labels = { A: "necesita el dinero en menos de 2 años", B: "horizonte de 3–5 años para algo específico", C: "10+ años, busca independencia financiera o retiro", D: "largo plazo sin prisa, construir patrimonio" };
    const q3Labels = { A: "principiante — apenas empieza", B: "básico — conoce CETES, interés compuesto, fondos indexados", C: "intermedio — entiende P/E, diversificación, riesgo ajustado", D: "avanzado — maneja análisis fundamental, derivados, ciclos" };
    const q4Labels = { A: "conservador — prefiere $5K garantizado sin riesgo", B: "moderado-bajo — acepta riesgo de $5K por posible $15K", C: "moderado-alto — acepta riesgo de $20K por posible $40K", D: "especulador — arriesga todo por posible $120K" };
    const q5Labels = { A: "pasivo — prefiere inversión automática sin monitoreo", B: "semipasivo — revisión mensual o trimestral", C: "activo — revisiones semanales con ajustes", D: "muy activo — gestión diaria dedicada" };
    // Derive behavioral flags from quiz answers for contradiction detection
    const panicFlag = qa?.q1 === "A"
      ? "ALERTA: declaró que vende ante caídas — muy probable que entre en pánico con pérdidas reales"
      : qa?.q1 === "D"
      ? "Declaró que compra más en caídas — si muestra pánico en conversación, es una contradicción fuerte"
      : "";
    const speculationFlag = qa?.q4 === "A"
      ? "ALERTA: eligió el escenario más conservador con dinero real — si pide activos especulativos, nómbralo"
      : qa?.q4 === "D"
      ? "Declaró apetito especulativo máximo — si entra en pánico con volatilidad normal, es contradicción"
      : "";

    // Portfolio block — `positions` is one row per purchase lot (buying more
    // of a ticker you already hold adds a new lot, by design), so aggregate
    // by ticker first or a stock bought twice reads as two separate
    // holdings with split weights/P&L instead of one combined position.
    const holdingsMap = new Map<string, { ticker: string; name?: string; shares: number; invested: number }>();
    for (const p of positions) {
      const invested = p.shares * p.avgPrice;
      const existing = holdingsMap.get(p.ticker);
      if (existing) {
        existing.shares += p.shares;
        existing.invested += invested;
      } else {
        holdingsMap.set(p.ticker, { ticker: p.ticker, name: p.name, shares: p.shares, invested });
      }
    }
    const holdings = Array.from(holdingsMap.values());

    let portfolioBlock = "\n\n[PORTAFOLIO REAL DEL USUARIO]";
    if (holdings.length === 0) {
      portfolioBlock += "\nEl usuario aún no tiene posiciones registradas en su portafolio.";
    } else {
      let totalInvested = 0;
      let totalCurrent = 0;
      const posLines: { h: typeof holdings[0]; invested: number; current: number; currentPrice: number }[] = [];
      for (const h of holdings) {
        const avgPrice = h.shares > 0 ? h.invested / h.shares : 0;
        const currentPrice = livePrices[h.ticker] ?? avgPrice;
        const current = h.shares * currentPrice;
        totalInvested += h.invested;
        totalCurrent += current;
        posLines.push({ h, invested: h.invested, current, currentPrice });
      }
      portfolioBlock += `\nCapital invertido: $${totalInvested.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
      portfolioBlock += `\nValor actual: $${totalCurrent.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
      const totalPnl = totalInvested > 0 ? ((totalCurrent - totalInvested) / totalInvested * 100) : 0;
      portfolioBlock += ` (${totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(1)}% total)`;
      portfolioBlock += `\n\nPosiciones (${holdings.length}):`;
      for (const { h, invested, current, currentPrice } of posLines) {
        const weight = totalCurrent > 0 ? (current / totalCurrent * 100) : 0;
        const pnl = invested > 0 ? ((current - invested) / invested * 100) : 0;
        const hasLive = !!livePrices[h.ticker];
        const avgPrice = h.shares > 0 ? h.invested / h.shares : 0;
        portfolioBlock += `\n- ${h.ticker}${h.name ? ` (${h.name})` : ""}: ${h.shares} acc × $${avgPrice.toFixed(2)} compra${hasLive ? ` | Precio actual: $${currentPrice.toFixed(2)} | P&L: ${pnl >= 0 ? "+" : ""}${pnl.toFixed(1)}%` : ""} | Peso: ${weight.toFixed(1)}%`;
      }
      portfolioBlock += `\n\nUsa este portafolio para contextualizar cualquier pregunta del usuario. Analiza concentración, diversificación, correlaciones entre posiciones y cómo cada posición encaja con su perfil de riesgo. NO recomiendes comprar ni vender activos específicos — guía con análisis educativo y preguntas que ayuden al usuario a pensar por sí mismo.`;
    }

    return `[PERFIL DEL USUARIO — usa esta información para PERSONALIZAR y DETECTAR CONTRADICCIONES]
Nombre: ${profile.name}
Edad: ${profile.birth_date ? getAge(profile.birth_date) : "—"} años
Ingresos mensuales: $${Number(profile.monthly_income).toLocaleString()} USD
Aportación mensual: $${Number(profile.monthly_contribution).toLocaleString()} USD
Perfil calculado: ${riskLabel}

Diagnóstico de inversor (respuestas del cuestionario inicial):
- Comportamiento declarado ante caídas: ${qa?.q1 ? q1Labels[qa.q1] : "no disponible"}
- Horizonte / objetivo: ${qa?.q2 ? q2Labels[qa.q2] : "no disponible"}
- Nivel de conocimiento: ${qa?.q3 ? q3Labels[qa.q3] : "no disponible"}
- Tolerancia al riesgo con dinero real: ${qa?.q4 ? q4Labels[qa.q4] : "no disponible"}
- Estilo de gestión: ${qa?.q5 ? q5Labels[qa.q5] : "no disponible"}
${panicFlag ? `\n⚠️ ${panicFlag}` : ""}${speculationFlag ? `\n⚠️ ${speculationFlag}` : ""}${portfolioBlock}

Instrucciones críticas:
1. Llama siempre a este usuario por su nombre (${profile.name.split(" ")[0]}).
2. Adapta el nivel de explicación a su conocimiento.
3. Si el usuario pregunta o actúa de forma que contradice su perfil declarado (ej: perfil agresivo entra en pánico, perfil conservador pide especular), DEBES nombrarlo directamente con empatía y recalibrar tu asesoría al perfil revelado por su comportamiento real.
4. ${language === "en" ? "Always respond in English." : "Responde siempre en español."}`;
  };

  const openPaywall = (reason: string) => {
    setPaywallReason(reason);
    setPaywallVisible(true);
  };

  const handleStop = () => {
    cancelRef.current.cancelled = true;
    setStreaming(false);
    // The empty assistant placeholder pushed at send time never gets any
    // content once cancelled (chatApi.stream's chunk loop breaks
    // immediately) — remove it instead of leaving a permanent blank bubble.
    const current = currentMessages();
    const last = current[current.length - 1];
    if (last && last.role === "assistant" && last.content === "") {
      setMessages(current.slice(0, -1));
    }
  };

  const handleEditMessage = (index: number, content: string) => {
    if (streaming) {
      cancelRef.current.cancelled = true;
      setStreaming(false);
    }
    setMessages(messages.slice(0, index));
    // The discarded reply's action chips (decision/add_position/import
    // buttons, carrying tickers/import ids for a turn that no longer
    // exists) otherwise kept rendering attached to whatever became the
    // new "last assistant message."
    setPendingActions(null);
    setCommittedActions(new Set());
    setInput(content);
    inputRef.current?.focus();
  };

  const _clearRecordingTimers = () => {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    if (meteringRef.current) { clearInterval(meteringRef.current); meteringRef.current = null; }
  };

  const startRecording = async () => {
    try {
      const { granted } = await requestRecordingPermissionsAsync();
      if (!granted) {
        Alert.alert(t("chat.micPermissionError"));
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setIsRecording(true);
      setRecordingSecs(0);
      setShowRecordingModal(true);

      timerRef.current = setInterval(() => setRecordingSecs((s) => s + 1), 1000);

      meteringRef.current = setInterval(() => {
        try {
          const st = recorder.getStatus();
          if (st?.isRecording) {
            const metering: number = st.metering ?? -60;
            const level = Math.max(0, Math.min(1, (metering + 60) / 60));
            waveAnimValues.forEach((val, i) => {
              const phase = (i / waveAnimValues.length) * Math.PI * 2;
              const idle = 0.07 + 0.06 * Math.sin(Date.now() / 400 + phase);
              const target = level > 0.05
                ? Math.max(0.06, level * (0.45 + 0.55 * Math.abs(Math.sin(i * 1.4 + Date.now() / 120))))
                : idle;
              Animated.timing(val, { toValue: target, duration: 80, useNativeDriver: false }).start();
            });
          }
        } catch {}
      }, 80);
    } catch {}
  };

  const cancelRecording = async () => {
    _clearRecordingTimers();
    if (recorder.isRecording) {
      try { await recorder.stop(); } catch {}
      await setAudioModeAsync({ allowsRecording: false });
    }
    waveAnimValues.forEach((v) => v.setValue(0.12));
    setIsRecording(false);
    setShowRecordingModal(false);
    setRecordingSecs(0);
  };

  const stopRecording = async () => {
    // `recorder.isRecording` is a native flag that doesn't necessarily flip
    // synchronously between two very fast taps on the stop button — this
    // ref-based guard (set before any await, unlike isTranscribing which
    // was only set after this check) is what actually prevents two
    // concurrent transcribe+send calls for the same recording.
    if (stoppingRecordingRef.current) return;
    stoppingRecordingRef.current = true;
    _clearRecordingTimers();
    setShowRecordingModal(false);
    if (!recorder.isRecording) { stoppingRecordingRef.current = false; return; }
    setIsRecording(false);
    setIsTranscribing(true);
    waveAnimValues.forEach((v) => v.setValue(0.12));
    try {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      const uri = recorder.uri;
      if (!uri) {
        Alert.alert(t("chat.errorTitle"), t("chat.audioNotObtained"));
        return;
      }
      const { data } = await chatApi.transcribe(uri);
      if (data?.text) {
        voiceInputRef.current = true;
        sendMessage(data.text);
      } else {
        Alert.alert(t("chat.noResultTitle"), t("chat.noVoiceDetected"));
      }
    } catch (e: unknown) {
      const err = e as { response?: { data?: { detail?: string } }; message?: string };
      const msg = err?.response?.data?.detail || err?.message || t("chat.unknownError");
      Alert.alert(t("chat.transcribeErrorTitle"), msg);
    } finally {
      setIsTranscribing(false);
      setRecordingSecs(0);
      stoppingRecordingRef.current = false;
    }
  };

  const playMessageAudio = async (text: string, idx: number) => {
    if (soundRef.current) {
      soundRef.current.pause();
      soundRef.current.remove();
      soundRef.current = null;
      if (playingIdx === idx) { setPlayingIdx(null); return; }
    }
    setIsLoadingAudio(true);
    setPlayingIdx(idx);
    try {
      const { data } = await chatApi.speak(text);
      if (!data?.audio) {
        setPlayingIdx(null);
        setIsLoadingAudio(false);
        return;
      }
      const path = (FileSystem.cacheDirectory ?? "") + "nuvos_tts.mp3";
      await FileSystem.writeAsStringAsync(path, data.audio, { encoding: FileSystem.EncodingType.Base64 });
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
      const sound = createAudioPlayer({ uri: path });
      soundRef.current = sound;
      setIsLoadingAudio(false);
      sound.play();
      // expo-audio@57's shipped .d.ts drops addListener from AudioPlayer's
      // type (it's really there at runtime — AudioPlayer extends
      // EventEmitter — this is an upstream type-declaration gap, confirmed
      // in isolation against expo-modules-core@57.0.18, the latest 57.x).
      (sound as any).addListener("playbackStatusUpdate", (status: any) => {
        if (status.isLoaded && status.didJustFinish) {
          setPlayingIdx(null);
          sound.remove();
          soundRef.current = null;
        }
      });
    } catch {
      setPlayingIdx(null);
      setIsLoadingAudio(false);
    }
  };

  const handlePickImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== "granted") return;
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        base64: true,
        quality: 0.7,
        allowsMultipleSelection: true,
        selectionLimit: 8,
      });
      if (!result.canceled && result.assets.length > 0) {
        const toAdd = result.assets.filter((a) => a.base64).slice(0, 8 - pendingImages.length);
        const newImgs = toAdd.map((a) => ({ data: a.base64!, type: a.mimeType ?? "image/jpeg", uri: a.uri }));
        setPendingImages((prev) => [...prev, ...newImgs].slice(0, 8));
      }
    } catch (e: unknown) {
      const err = e as { message?: string };
      Alert.alert(t("chat.unknownError"), err?.message || t("chat.unknownError"));
    }
  };

  const sendMessage = async (text?: string) => {
    const msg = text || input.trim();
    if ((!msg && pendingImages.length === 0) || streaming) return;

    // Client-side free limit check
    if (!isPremiumAccess && remaining <= 0) {
      const mins = resetMinutes(subStore.msgWindowStart);
      posthog.capture("ai_chat_limit_reached", { free_limit: FREE_MSG_LIMIT, reset_minutes: mins });
      openPaywall(t("chat.limitReached", { limit: FREE_MSG_LIMIT, mins }));
      return;
    }

    const imagesToSend = [...pendingImages];
    setInput("");
    setPendingImages([]);
    cancelRef.current.cancelled = false;

    const saveMsg = msg || (imagesToSend.length === 1 ? t("chat.imagesSentOne") : t("chat.imagesSentOther", { count: imagesToSend.length }));
    isAtBottom.current = true;
    const userMsg: Message = {
      role: "user",
      content: msg,
      images: imagesToSend.length > 0 ? imagesToSend.map((i) => ({ uri: i.uri })) : undefined,
      timestamp: Date.now(),
    };
    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    localFingerprintsRef.current.add(fp("user", saveMsg));
    syncCursorRef.current = new Date().toISOString();
    chatApi.saveMessage("user", saveMsg, currentId).catch(() => {});

    const profileCtx = buildProfileContext();
    const recentHistory = newMessages.slice(-18);
    const historyForApi = profileCtx
      ? [
          { role: "user", content: profileCtx },
          { role: "assistant", content: `Entendido. Tengo en cuenta el perfil de ${profile?.name?.split(" ")[0] || "usuario"} para personalizar mis respuestas.` },
          ...recentHistory,
        ]
      : newMessages.slice(-20);

    const withAssistant = [...newMessages, { role: "assistant" as const, content: "" }];
    setMessages(withAssistant);
    setStreaming(true);
    setLastTicker(null);

    incrementMsgCount();
    posthog.capture("ai_message_sent", {
      has_images: imagesToSend.length > 0,
      image_count: imagesToSend.length,
      is_voice: voiceInputRef.current,
      is_premium: isPremiumAccess,
      messages_remaining: remaining - 1,
    });

    const ctxToSend = notificationContext;
    setNotificationContext(null);
    setPendingActions(null);
    let full = "";
    try {
      await chatApi.stream(
        msg,
        historyForApi as Array<{ role: string; content: string }>,
        (chunk) => {
          full += chunk;
          setMessages([...withAssistant.slice(0, -1), { role: "assistant", content: full, timestamp: Date.now() }]);
        },
        () => {
          setStreaming(false);
          localFingerprintsRef.current.add(fp("assistant", full));
          syncCursorRef.current = new Date().toISOString();
          // No saveMessage() here — chat_message() on the backend already
          // persisted this reply itself (see sessionId passed to
          // chatApi.stream below) as soon as it finished generating, so a
          // second save here would just duplicate the chat_history row.
          if (voiceInputRef.current) {
            voiceInputRef.current = false;
            playMessageAudio(full, withAssistant.length - 1);
          }
        },
        (a) => {
          const d: BehavioralDiagnosis = { score: a.s, profile: a.p, signals: a.sig, confidence: a.conf };
          updateMaturity(a.sig);
          setDiagnosis(d, maturityScore);
        },
        (tickers) => { if (tickers.length > 0) setLastTicker(tickers[0]); },
        profile?.mentor,
        cancelRef.current,
        null,
        null,
        imagesToSend.length > 0 ? imagesToSend.map((i) => ({ data: i.data, type: i.type })) : null,
        ctxToSend,
        (actions) => { setPendingActions(actions); setCommittedActions(new Set()); },
        currentId,
      );
    } catch (err: unknown) {
      if (cancelRef.current.cancelled) {
        // The user tapped Stop while chatApi.stream was still waiting on
        // the network (its retry chain can take minutes). handleStop
        // already cleared the placeholder bubble and may have been
        // followed by several newer messages since — this stale closure's
        // `withAssistant` snapshot must never overwrite the current
        // conversation (the actual Apple-adjacent bug: it silently
        // clobbered everything typed/received after Stop).
        return;
      }
      const errObj = err as { response?: { status?: number; data?: { detail?: { message?: string } } }; message?: string };
      // 429 = message limit hit server-side
      if (errObj?.response?.status === 429) {
        const detail = errObj.response.data?.detail;
        const serverMsg = (typeof detail === "object" ? detail?.message : String(detail)) ?? t("chat.limitReachedFallback");
        setMessages([...withAssistant.slice(0, -1)]);
        upsellTrigger("msg_limit_hit");
        openPaywall(serverMsg);
      } else {
        const errMsg = errObj?.message ?? String(err);
        if (__DEV__) console.error("[chat] sendMessage error:", errMsg, err);
        setMessages([...withAssistant.slice(0, -1), { role: "assistant", content: t("chat.errorProcessing") }]);
        // One-tap resend (all automatic retries already failed) — never
        // make the user retype the question.
        if (msg) setPendingActions([{ type: "chat", label: t("chat.retry"), data: { message: msg } }]);
      }
      setStreaming(false);
    }
  };

  // Auto-send the prefilled ?msg= when it arrives with &autosend=1 (used by
  // the "Analizar con Arthur" button on Acciones Subvaluadas) — every
  // other existing caller of ?msg= (notification deep links) keeps only
  // prefilling the input via the effect above, unchanged.
  useEffect(() => {
    if (msgParam && autosend === "1") {
      sendMessage(decodeURIComponent(msgParam));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgParam, autosend]);

  const renderMessage = ({ item, index }: { item: Message; index: number }) => {
    const isUser = item.role === "user";
    const isLastAssistant = !isUser && index === messages.length - 1;
    const showChart = isLastAssistant && !streaming && !!lastTicker;
    const timeStr = item.timestamp
      ? new Date(item.timestamp).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" })
      : "";

    if (isUser) {
      return (
        <View style={{ alignItems: "flex-end", marginBottom: 14 }}>
        <View style={styles.userRow}>
          <View style={[styles.userBubble, { backgroundColor: colors.accent }]}>
            {item.images && item.images.length > 0 && (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginBottom: item.content ? 6 : 0 }}>
                {item.images.map((img, idx) => (
                  <Image key={idx} source={{ uri: img.uri }}
                    style={{ width: 120, height: 100, borderRadius: 10, resizeMode: "cover" }} />
                ))}
              </View>
            )}
            {!!item.content && <Text style={styles.userText}>{item.content}</Text>}
            {!!timeStr && (
              <View style={styles.timeRowUser}>
                <Text style={styles.timeUser}>{timeStr}</Text>
                <Ionicons name="checkmark-done-outline" size={12} color="rgba(255,255,255,0.75)" />
              </View>
            )}
          </View>
          <TouchableOpacity style={[styles.editBtn, { backgroundColor: colors.card, borderColor: colors.border }]} onPress={() => handleEditMessage(index, item.content)}>
            <Ionicons name="pencil" size={12} color={colors.textSub} />
          </TouchableOpacity>
        </View>
        </View>
      );
    }

    return (
      <View style={styles.aiRow}>
        <View style={styles.aiHeader}>
          {mentor && mentorPhoto ? (
            <Image source={mentorPhoto} style={styles.aiAvatar} />
          ) : !mentor ? (
            <Image source={ARTHUR_PHOTO} style={styles.aiAvatar} />
          ) : (
            <View style={[styles.aiAvatar, { backgroundColor: mentor.color + "22", alignItems: "center", justifyContent: "center" }]}>
              <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: mentor.color }}>{mentor.name.charAt(0)}</Text>
            </View>
          )}
          <Text style={[styles.senderName, { color: colors.text }]}>{mentor?.name ?? t("chat.mentorAiFallback")}</Text>
          <Ionicons name="checkmark-circle" size={13} color={mentor?.color ?? colors.accentLight} />
        </View>
        <View style={styles.aiBubble}>
          <Markdown style={markdownStyles} rules={markdownRules}>{item.content || ""}</Markdown>
          {streaming && isLastAssistant && item.content === "" && (
            <TypingIndicator color={colors.accentLight} />
          )}
          {!!timeStr && item.content !== "" && (
            <Text style={styles.timeAI}>{timeStr}</Text>
          )}
          {item.content !== "" && !(streaming && isLastAssistant) && (
            <View style={styles.aiFooter}>
              <Text style={[styles.aiDisclaimer, { flex: 1 }]}>
                {t("chat.disclaimer")}
              </Text>
              <TouchableOpacity
                onPress={() => playMessageAudio(item.content, index)}
                disabled={isLoadingAudio && playingIdx !== index}
                style={styles.speakerBtn}
              >
                <Ionicons
                  name={
                    playingIdx === index
                      ? isLoadingAudio ? "hourglass-outline" : "stop-circle-outline"
                      : "volume-medium-outline"
                  }
                  size={15}
                  color={playingIdx === index ? colors.accentLight : colors.textMuted}
                />
              </TouchableOpacity>
            </View>
          )}
        </View>
        {showChart && <StockChart ticker={lastTicker!} />}
        {isLastAssistant && pendingActions && !streaming && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6, marginLeft: 4 }}>
            {pendingActions.map((action, ai) => (
              <View key={ai} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <TouchableOpacity
                  onPress={() => {
                    if (action.type === "decision") {
                      // Logs immediately with Arthur's own suggested data —
                      // no confirmation modal, matching every other chip type
                      // here which all execute right away too.
                      const d = action.data as Record<string, string>;
                      decisionsApi.log({ action: d.action ?? "hold", ticker: d.ticker ?? "", notes: d.notes ?? "", date: new Date().toISOString() }).catch(() => {});
                    } else if (action.type === "chat") {
                      const d = action.data as Record<string, string>;
                      sendMessage(d.message);
                    } else if (action.type === "import_apply" || action.type === "import_dismiss") {
                      // Importación automática por correo — one-tap register / dismiss.
                      const d = action.data as { import_id: string; portfolio_id?: string };
                      setPendingActions(null);
                      const say = (content: string) => {
                        const cur = useChatStore.getState().currentMessages();
                        setMessages([...cur, { role: "assistant", content, timestamp: Date.now() }]);
                        chatApi.saveMessage("assistant", content, currentId).catch(() => {});
                      };
                      if (action.type === "import_dismiss") {
                        importsApi.dismiss(d.import_id).catch(() => {});
                        say(t("emailImport.dismissed"));
                      } else {
                        importsApi.apply(d.import_id, d.portfolio_id).then((r) => {
                          const res = r.data as { ok: boolean; reason?: string; applied?: unknown[]; portfolio_name?: string; portfolios?: { portfolio_id: string; portfolio_name?: string }[]; import_currency?: string; portfolio_currency?: string };
                          if (res.ok) {
                            const n = res.applied?.length ?? 0;
                            say(n > 0 ? t("emailImport.applied", { count: n, portfolio: res.portfolio_name ?? "" }) : t("emailImport.appliedNothing"));
                          } else if (res.reason === "choose_portfolio") {
                            say(t("emailImport.choosePortfolio"));
                            setPendingActions((res.portfolios ?? []).map((p) => ({ type: "import_apply", label: p.portfolio_name ?? p.portfolio_id, data: { import_id: d.import_id, portfolio_id: p.portfolio_id } })));
                          } else if (res.reason === "currency_mismatch") {
                            say(t("emailImport.currencyMismatch", { importCur: res.import_currency, portCur: res.portfolio_currency }));
                          } else {
                            say(t("emailImport.applyError"));
                          }
                        }).catch(() => say(t("emailImport.applyError")));
                      }
                    } else if (action.type === "add_position") {
                      // Prefills the manual add form on the portfolio tab and
                      // opens it there for a final review — same "AI pre-fill +
                      // mandatory human confirm" pattern as the screenshot
                      // import, never writes straight to the store from chat.
                      const d = action.data as Record<string, string | number>;
                      router.push({
                        pathname: "/(tabs)/portfolio",
                        params: { add: String(d.ticker ?? ""), shares: String(d.shares ?? ""), price: String(d.price ?? "") },
                      });
                    }
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 13,
                    paddingVertical: 8,
                    borderRadius: 20,
                    borderWidth: 1,
                    borderColor: action.type === "decision" || action.type === "add_position" ? "rgba(0,185,109,0.4)" : colors.border,
                    backgroundColor: action.type === "decision" || action.type === "add_position" ? "rgba(0,185,109,0.10)" : colors.bgRaised,
                  }}
                >
                  <Ionicons
                    name={action.type === "decision" ? "create-outline" : action.type === "add_position" ? "briefcase-outline" : action.type === "watchlist" ? "eye-outline" : action.type === "alert" ? "notifications-outline" : "arrow-forward"}
                    size={13}
                    color={action.type === "decision" || action.type === "add_position" ? colors.accentLight : colors.textSub}
                  />
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_600SemiBold", color: action.type === "decision" || action.type === "add_position" ? colors.accentLight : colors.textSub }}>
                    {action.label}
                  </Text>
                </TouchableOpacity>
                {action.type !== "chat" && action.type !== "add_position" && !action.type.startsWith("import_") && (
                  <TouchableOpacity
                    onPress={async () => {
                      if (committedActions.has(ai)) return;
                      try {
                        const { default: api } = await import("../../src/lib/api");
                        await api.post("/api/actions/commit", { type: action.type, label: action.label, data: action.data });
                        setCommittedActions(prev => new Set([...prev, ai]));
                      } catch { /* silent */ }
                    }}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: 13,
                      borderWidth: 1,
                      alignItems: "center",
                      justifyContent: "center",
                      borderColor: committedActions.has(ai) ? "rgba(0,185,109,0.4)" : colors.border,
                      backgroundColor: committedActions.has(ai) ? "rgba(0,185,109,0.10)" : colors.bgRaised,
                    }}
                  >
                    <Ionicons name={committedActions.has(ai) ? "checkmark" : "notifications-outline"} size={13} color={committedActions.has(ai) ? colors.accentLight : colors.textSub} />
                  </TouchableOpacity>
                )}
              </View>
            ))}
          </View>
        )}
      </View>
    );
  };

  const webContentStyle = Platform.OS === "web"
    ? { maxWidth: 860, width: "100%" as const, alignSelf: "center" as const, flex: 1 }
    : { flex: 1 };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={styles.container}
      keyboardVerticalOffset={headerHeight}
    >
    <SafeAreaView style={styles.flex} edges={["left", "right"]}>
      {/* ── Header ── */}
      {/* Diego, 2026-08-30: this used to also show the Nuvos AI logo on the
          left — the only tab screen with a logo in its header (home.tsx's
          header shows a greeting instead, see its own comment), a second
          logo that didn't belong here. Removed so this screen matches the
          rest of the app; mentor pill + actions now just space-between
          across the row. */}
      <View style={[styles.topBar, { borderBottomColor: colors.border, backgroundColor: colors.bg }]}>
        {/* Left: Arthur identity with online dot */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 11, flexShrink: 1 }}>
          <View>
            {mentor && mentorPhoto ? (
              <Image source={mentorPhoto} style={styles.headerAvatar} />
            ) : mentor ? (
              <View style={[styles.headerAvatar, { backgroundColor: mentor.color + "22", alignItems: "center", justifyContent: "center" }]}>
                <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: mentor.color }}>{mentor.name.charAt(0)}</Text>
              </View>
            ) : (
              <Image source={ARTHUR_PHOTO} style={styles.headerAvatar} />
            )}
            <View style={[styles.onlineDot, { borderColor: colors.bg }]} />
          </View>
          <View style={{ flexShrink: 1 }}>
            <Text numberOfLines={1} style={[styles.headerName, { color: colors.text }]}>
              {mentor ? mentor.name : t("chat.mentorAiFallback")}
            </Text>
            <Text numberOfLines={1} style={[styles.headerStatus, { color: colors.accentLight }]}>
              {mentor ? mentor.badge : t("chat.online")}
            </Text>
          </View>
        </View>

        {/* Right: actions */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <TouchableOpacity
            onPress={() => setTutorialVisible(true)}
            style={[styles.iconBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
          >
            <Ionicons name="help-circle-outline" size={18} color={colors.textSub} />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.newChatBtn, { backgroundColor: colors.accent + "1A", borderColor: colors.accent + "40" }]}
            onPress={handleNewChat}
            disabled={streaming}
          >
            <Ionicons name="create-outline" size={15} color={colors.accentLight} />
            <Text style={[styles.newChatBtnText, { color: colors.accentLight }]}>{t("chat.newChat")}</Text>
          </TouchableOpacity>
        </View>
      </View>

        <View style={webContentStyle}>
          {messages.length === 0 ? (
            <ScrollView
              style={styles.flex}
              contentContainerStyle={styles.empty}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {/* ── Hero card — redesign 2026-09-28: emerald gradient, glowing
                  photo, big greeting, glass context chips ── */}
              <View style={styles.heroCard}>
                <LinearGradient
                  colors={mentor ? [mentor.color + "55", "#0A1C1D", "#080E16"] : ["#0F3326", "#0A1C1D", "#080E16"]}
                  locations={[0, 0.55, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                  style={StyleSheet.absoluteFill}
                />
                <View pointerEvents="none" style={[styles.heroGlow, { backgroundColor: "rgba(0,232,135,0.16)" }]} />
                <View pointerEvents="none" style={[styles.heroGlow2, { backgroundColor: "rgba(59,130,246,0.12)" }]} />

                <View style={styles.heroContent}>
                  <View style={styles.heroAvatarWrap}>
                    <PulseHalo size={124} color={mentor?.color ?? "#00D47E"} />
                    <View style={[styles.heroAvatarRing, { borderColor: mentor?.color ?? "#00D47E" }]}>
                      {mentor && mentorPhoto ? (
                        <Image source={mentorPhoto} style={styles.heroAvatar} />
                      ) : !mentor ? (
                        <Image source={ARTHUR_PHOTO} style={styles.heroAvatar} />
                      ) : (
                        <View style={[styles.heroAvatar, { backgroundColor: mentor.color + "30", alignItems: "center", justifyContent: "center" }]}>
                          <Text style={{ fontSize: 38, fontFamily: "DMSans_800ExtraBold", color: "#fff" }}>{mentor.name.charAt(0)}</Text>
                        </View>
                      )}
                    </View>
                    <View style={styles.heroOnline}>
                      <View style={styles.heroOnlineDot} />
                      <Text style={styles.heroOnlineText}>{t("chat.online")}</Text>
                    </View>
                  </View>

                  <Text style={styles.heroTitle}>
                    {mentor ? mentor.name : welcomeSegment !== "guest" && profile?.name ? t("chat.welcome.hello", { name: profile.name.split(" ")[0] }) : t("chat.welcome.helloNoName")}
                  </Text>
                  {mentor ? (
                    <Text style={styles.heroSub}>{mentor.title}</Text>
                  ) : (
                    // Diego, 2026-09-28 — Arthur's opening message, verbatim.
                    <>
                      <Text style={styles.heroIam}>{t("chat.welcome.iam")}</Text>
                      <Text style={styles.heroTagline}>{t(`chat.welcome.segments.${welcomeSegment}.line`)}</Text>
                    </>
                  )}

                  {mentor && (
                    <View style={styles.principlesRow}>
                      {mentor.principles.map((p, i) => (
                        <View key={i} style={styles.glassChip}>
                          <Text style={styles.glassChipText}>{p}</Text>
                        </View>
                      ))}
                    </View>
                  )}

                  {/* Context chips */}
                  {profile && (
                    <View style={[styles.principlesRow, { marginTop: 16 }]}>
                      {profile.risk_tolerance && riskCfg && (
                        <View style={styles.glassChip}>
                          <Ionicons name="speedometer-outline" size={12} color="#00D47E" />
                          <Text style={styles.glassChipText}>{riskCfg.label}</Text>
                        </View>
                      )}
                      <View style={styles.glassChip}>
                        <Ionicons name="school-outline" size={12} color="#00D47E" />
                        <Text style={styles.glassChipText}>{getLevelLabel(t, getUserLevel(profile))}</Text>
                      </View>
                      {distinctPositionsCount > 0 && (
                        <View style={styles.glassChip}>
                          <Ionicons name="briefcase-outline" size={12} color="#00D47E" />
                          <Text style={styles.glassChipText}>{t("chat.positionsCount", { count: distinctPositionsCount })}</Text>
                        </View>
                      )}
                      {!isPremiumAccess && (
                        <View style={[styles.glassChip, { backgroundColor: "rgba(245,158,11,0.16)", borderColor: "rgba(245,158,11,0.4)" }]}>
                          <Ionicons name="chatbubble-ellipses-outline" size={12} color="#FBBF24" />
                          <Text style={[styles.glassChipText, { color: "#FDE68A" }]}>{t("chat.msgRemaining", { count: remaining })}</Text>
                        </View>
                      )}
                    </View>
                  )}
                </View>
              </View>

              {/* ── "¿Qué quieres analizar hoy?" — Diego's 4 starter categories;
                  tapping one sends its example question. ── */}
              <View style={styles.suggestHeader}>
                <View style={[styles.suggestHeaderIcon, { backgroundColor: colors.accent + "1A" }]}>
                  <Ionicons name="sparkles" size={13} color={colors.accentLight} />
                </View>
                <Text style={[styles.suggestLabel, { color: colors.text, flexShrink: 1 }]}>{t(`chat.welcome.segments.${welcomeSegment}.question`)}</Text>
              </View>
              <View style={styles.suggestGrid}>
                {(t(`chat.welcome.segments.${welcomeSegment}.items`, { returnObjects: true }) as string[]).map((q, i) => (
                  <TouchableOpacity
                    key={i}
                    activeOpacity={0.8}
                    style={[styles.suggestCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                    onPress={() => sendMessage(q)}
                  >
                    <View style={[styles.suggestIcon, { backgroundColor: colors.accent + "1A" }]}>
                      <Ionicons name={SUGGESTION_ICONS[i % SUGGESTION_ICONS.length]} size={17} color={colors.accentLight} />
                    </View>
                    <Text style={[styles.catLabel, { color: colors.text, flex: 1, fontFamily: "DMSans_700Bold" }]}>{q}</Text>
                    <Ionicons name="arrow-forward" size={15} color={colors.accentLight} />
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>
          ) : (
            <FlatList
              ref={listRef}
              data={messages}
              keyExtractor={(_, i) => i.toString()}
              renderItem={renderMessage}
              contentContainerStyle={styles.list}
              onContentSizeChange={() => {
                if (isAtBottom.current) listRef.current?.scrollToEnd({ animated: false });
              }}
              onScroll={({ nativeEvent: e }) => {
                const atBottom = e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 80;
                isAtBottom.current = atBottom;
                setShowScrollBtn(!atBottom);
              }}
              scrollEventThrottle={100}
              keyboardShouldPersistTaps="handled"
              removeClippedSubviews
              initialNumToRender={12}
              maxToRenderPerBatch={6}
              windowSize={8}
              style={styles.flex}
            />
          )}

          {showScrollBtn && (
            <TouchableOpacity
              onPress={() => listRef.current?.scrollToEnd({ animated: true })}
              style={{
                position: "absolute", bottom: 80, alignSelf: "center", zIndex: 20,
                width: 36, height: 36, borderRadius: 18,
                backgroundColor: colors.card,
                borderWidth: 1, borderColor: colors.border,
                alignItems: "center", justifyContent: "center",
                shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
                elevation: 4,
              }}
            >
              <Ionicons name="chevron-down" size={20} color={colors.text} />
            </TouchableOpacity>
          )}

          {/* Uso extra choice — only while pending; Arthur answers either way. */}
          {isPremiumAccess && <UsageMeterCard variant="banner" refreshKey={streaming ? -1 : messages.length} />}

          {!isPremiumAccess && (
            <TouchableOpacity
              style={[
                styles.premiumBadge,
                remaining <= 0 && { backgroundColor: "rgba(239,68,68,0.10)", borderColor: "rgba(239,68,68,0.30)" },
              ]}
              onPress={() => openPaywall(t("chat.unlimitedPremium"))}
            >
              {remaining <= 0 ? (
                <>
                  <Ionicons name="time-outline" size={13} color="#ef4444" />
                  <Text style={[styles.premiumBadgeText, { color: "#ef4444" }]}>
                    {(() => {
                      const mins = resetMinutes(subStore.msgWindowStart);
                      const hrs = Math.floor(mins / 60);
                      const min = mins % 60;
                      const timeStr = hrs > 0 ? `${hrs}h ${min > 0 ? `${min}min` : ""}`.trim() : `${mins}min`;
                      return t("chat.unlimitedOrWait", { time: timeStr });
                    })()}
                  </Text>
                </>
              ) : (
                <>
                  <Ionicons name="star" size={11} color="#f59e0b" />
                  <Text style={styles.premiumBadgeText}>
                    {remaining <= 5
                      ? t("chat.msgsLeftToday", { count: remaining, plural: remaining === 1 ? "" : "s" })
                      : t("chat.unlimitedPremium")}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}

          {pendingImages.length > 0 && (
            <View style={{ paddingHorizontal: 12, paddingBottom: 6, flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {pendingImages.map((img, idx) => (
                <View key={idx} style={{ position: "relative", width: 60, height: 60 }}>
                  <Image source={{ uri: img.uri }} style={{ width: 60, height: 60, borderRadius: 10 }} />
                  <TouchableOpacity
                    onPress={() => setPendingImages((prev) => prev.filter((_, i) => i !== idx))}
                    style={{ position: "absolute", top: -5, right: -5, width: 18, height: 18, borderRadius: 9, backgroundColor: "rgba(0,0,0,0.75)", alignItems: "center", justifyContent: "center" }}
                  >
                    <Ionicons name="close" size={11} color="white" />
                  </TouchableOpacity>
                </View>
              ))}
              {pendingImages.length < 8 && (
                <TouchableOpacity
                  onPress={handlePickImage}
                  style={{ width: 60, height: 60, borderRadius: 10, borderWidth: 1.5, borderStyle: "dashed", borderColor: colors.border, alignItems: "center", justifyContent: "center" }}
                >
                  <Ionicons name="add" size={22} color={colors.textMuted} />
                </TouchableOpacity>
              )}
            </View>
          )}
          {/* ── Input card — redesign 2026-09-28: floating rounded composer
              with attach + mic inside, gradient send button, pill tools ── */}
          <View style={[styles.inputCard, { borderTopColor: colors.border, backgroundColor: colors.bg }]}>
            <View style={[styles.inputInner, { backgroundColor: colors.card, borderColor: input.trim() ? colors.accent + "66" : colors.border }]}>
              <TouchableOpacity
                onPress={handlePickImage}
                disabled={streaming || pendingImages.length >= 8}
                style={[styles.inputSideBtn, { backgroundColor: colors.bgRaised ?? colors.bg, opacity: (streaming || pendingImages.length >= 8) ? 0.4 : 1 }]}
              >
                <Ionicons name="add" size={20} color={colors.textSub} />
              </TouchableOpacity>
              <TextInput
                ref={inputRef}
                style={[styles.input, { color: colors.text }]}
                value={input}
                onChangeText={setInput}
                placeholder={pendingImages.length > 0 ? t("chat.inputPlaceholderWithImages") : t("chat.inputPlaceholderDefault")}
                placeholderTextColor={colors.placeholder}
                multiline
                editable={!streaming}
              />
              {!streaming && !input.trim() && pendingImages.length === 0 ? (
                <TouchableOpacity
                  onPress={isRecording ? stopRecording : startRecording}
                  disabled={isTranscribing}
                  style={[styles.sendButton, { backgroundColor: colors.bgRaised ?? colors.bg, shadowOpacity: 0 }]}
                >
                  <Ionicons name={isTranscribing ? "hourglass-outline" : isRecording ? "stop-circle" : "mic"} size={19} color={isRecording ? "#ef4444" : colors.accentLight} />
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={styles.sendButton}
                  onPress={streaming ? handleStop : () => sendMessage()}
                >
                  <LinearGradient colors={[colors.accentLight, colors.accent]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[StyleSheet.absoluteFill, { borderRadius: 21 }]} />
                  <Ionicons name={streaming ? "stop" : "arrow-up"} size={20} color="white" />
                </TouchableOpacity>
              )}
            </View>
            <View style={styles.inputToolbar}>
              <TouchableOpacity
                onPress={handlePickImage}
                disabled={streaming || pendingImages.length >= 8}
                style={[styles.toolbarBtn, { borderColor: colors.border, backgroundColor: colors.card, opacity: (streaming || pendingImages.length >= 8) ? 0.4 : 1 }]}
              >
                <Ionicons name="image-outline" size={15} color={colors.accentLight} />
                <Text style={[styles.toolbarBtnText, { color: colors.textSub }]}>{t("chat.toolbarImage")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={isRecording ? stopRecording : startRecording}
                disabled={streaming || isTranscribing}
                style={[styles.toolbarBtn, { borderColor: isRecording ? "rgba(239,68,68,0.4)" : colors.border, backgroundColor: colors.card, opacity: streaming ? 0.4 : 1 }]}
              >
                {isTranscribing ? (
                  <Ionicons name="hourglass-outline" size={15} color={colors.accentLight} />
                ) : (
                  <Ionicons name={isRecording ? "stop-circle" : "mic-outline"} size={15} color={isRecording ? "#ef4444" : colors.accentLight} />
                )}
                <Text style={[styles.toolbarBtnText, { color: isRecording ? "#ef4444" : colors.textSub }]}>
                  {isTranscribing ? t("chat.toolbarProcessing") : isRecording ? t("chat.toolbarStop") : t("chat.toolbarVoice")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => {
                  if (!isPremiumAccess) {
                    openPaywall(t("chat.voiceCallPremiumOnly"));
                    return;
                  }
                  setShowCallModal(true);
                }}
                disabled={streaming}
                style={[styles.toolbarBtn, { borderColor: colors.accent + "40", backgroundColor: colors.accent + "14", opacity: streaming ? 0.4 : 1 }]}
              >
                <Ionicons name="call" size={14} color={colors.accentLight} />
                <Text style={[styles.toolbarBtnText, { color: colors.accentLight }]}>{t("chat.toolbarCall")}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
    </SafeAreaView>

    <PaywallModal
      visible={paywallVisible}
      onClose={() => setPaywallVisible(false)}
      reason={paywallReason}
    />
    {activeOffer && (
      <UpsellModal
        visible={!!activeOffer}
        offer={activeOffer}
        userTier={upsellTier}
        prices={upsellPrices}
        triggerSource={upsellSource ?? undefined}
        onClose={upsellDismiss}
      />
    )}
    <FirstActionModal />
    <VoiceCallModal visible={showCallModal} onClose={() => setShowCallModal(false)} />
    <TutorialModal
      visible={tutorialVisible}
      onClose={() => { setTutorialVisible(false); markTutorialSeen(); }}
    />

    {/* ── Voice Recording Modal ── */}
    <Modal
      visible={showRecordingModal}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={cancelRecording}
    >
      <View style={{
        flex: 1, backgroundColor: "rgba(0,0,0,0.96)",
        alignItems: "center", justifyContent: "center",
      }}>
        <View style={{ alignItems: "center", paddingHorizontal: 40, width: "100%" }}>

          {/* Waveform bars */}
          <View style={{ flexDirection: "row", alignItems: "center", height: 80, gap: 3, marginBottom: 36 }}>
            {waveAnimValues.map((val, i) => (
              <Animated.View
                key={i}
                style={{
                  width: 5,
                  borderRadius: 3,
                  backgroundColor: "rgba(0,212,126,0.85)",
                  height: val.interpolate({ inputRange: [0, 1], outputRange: [4, 72] }),
                }}
              />
            ))}
          </View>

          {/* Timer */}
          <Text style={{
            fontSize: 54, fontFamily: "DMSans_800ExtraBold", color: "white",
            letterSpacing: 2, marginBottom: 6,
            fontVariant: ["tabular-nums"],
          }}>
            {String(Math.floor(recordingSecs / 60)).padStart(2, "0")}:{String(recordingSecs % 60).padStart(2, "0")}
          </Text>
          <Text style={{ fontSize: 13, color: "rgba(255,255,255,0.35)", marginBottom: 48 }}>
            {t("chat.recordingAudio")}
          </Text>

          {/* Stop button */}
          <TouchableOpacity
            onPress={stopRecording}
            activeOpacity={0.85}
            style={{
              width: 80, height: 80, borderRadius: 40,
              backgroundColor: "#ef4444",
              alignItems: "center", justifyContent: "center",
              marginBottom: 32,
              shadowColor: "#ef4444", shadowOpacity: 0.5,
              shadowRadius: 24, shadowOffset: { width: 0, height: 0 },
              elevation: 10,
            }}
          >
            <View style={{ width: 26, height: 26, borderRadius: 5, backgroundColor: "white" }} />
          </TouchableOpacity>

          {/* Cancel */}
          <TouchableOpacity onPress={cancelRecording} activeOpacity={0.6}>
            <Text style={{ fontSize: 14, fontFamily: "DMSans_500Medium", color: "rgba(255,255,255,0.38)" }}>
              {t("chat.cancel")}
            </Text>
          </TouchableOpacity>

        </View>
      </View>
    </Modal>

    </KeyboardAvoidingView>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.bg },
    flex: { flex: 1 },

    // Profile banner (risk bar at top)
    profileBanner: { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
    profileType: { fontSize: 12, fontFamily: "DMSans_700Bold", letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 8 },
    barTrack: { height: 5, borderRadius: 3, overflow: "hidden", flexDirection: "row", marginBottom: 4 },
    barFill: { height: "100%", borderRadius: 3 },
    barLabels: { flexDirection: "row", justifyContent: "space-between" },
    barLabelText: { fontSize: 10, letterSpacing: 0.2 },

    // Top bar
    topBar: {
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      paddingHorizontal: 16, paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    headerAvatar: { width: 40, height: 40, borderRadius: 20 },
    onlineDot: { position: "absolute", right: -1, bottom: -1, width: 13, height: 13, borderRadius: 7, backgroundColor: "#22c55e", borderWidth: 2.5 },
    headerName: { fontSize: 16.5, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3 },
    headerStatus: { fontSize: 12, fontFamily: "DMSans_600SemiBold", marginTop: 1 },
    newChatBtn: {
      flexDirection: "row", alignItems: "center", gap: 5,
      borderWidth: 1, borderRadius: 20, paddingHorizontal: 13, paddingVertical: 8,
    },
    newChatBtnText: { fontSize: 13, fontFamily: "DMSans_700Bold", letterSpacing: 0.1 },

    // Empty / welcome state
    empty: { flexGrow: 1, alignItems: "center", justifyContent: "flex-start", padding: 16, paddingTop: 16, paddingBottom: 24 },
    emptyTitle: { fontSize: 22, fontFamily: "DMSans_800ExtraBold", color: c.text, marginBottom: 6, letterSpacing: -0.5 },
    emptySubtitle: { fontSize: 14, color: c.textMuted, textAlign: "center", marginBottom: 32, lineHeight: 21 },
    emptyIconBox: {
      width: 80, height: 80, borderRadius: 24,
      alignItems: "center", justifyContent: "center",
      marginBottom: 16, borderWidth: 2,
    },
    quickChip: {
      borderRadius: 20, borderWidth: 1,
      paddingHorizontal: 14, paddingVertical: 7,
    },
    quickChipText: { fontSize: 13, fontFamily: "DMSans_500Medium" },
    suggestions: { width: "100%", gap: 8 },
    suggestion: {
      backgroundColor: c.card,
      borderWidth: 1, borderColor: c.border,
      borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14,
      flexDirection: "column", gap: 4,
    },
    suggestionBullet: { fontSize: 10, fontFamily: "DMSans_700Bold" },
    suggestionText: { color: c.textSub, fontSize: 13, lineHeight: 19 },

    // Message list
    list: { paddingHorizontal: 14, paddingVertical: 16, paddingBottom: 10 },

    // User message row
    userRow: {
      flexDirection: "row" as const,
      justifyContent: "flex-end" as const,
      alignItems: "flex-end" as const,
      gap: 4,
    },

    // AI message row
    aiRow: {
      marginBottom: 18,
      paddingHorizontal: 2,
    },
    aiHeader: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: 6 },
    aiAvatar: { width: 24, height: 24, borderRadius: 12 },

    // Sender name
    senderName: {
      fontSize: 13.5, fontFamily: "DMSans_800ExtraBold", color: c.text, letterSpacing: -0.1,
    },
    mentorAvatar: { width: 96, height: 96, borderRadius: 24, marginBottom: 14 },
    mentorAvatarEmoji: {
      width: 96, height: 96, borderRadius: 24,
      alignItems: "center", justifyContent: "center", marginBottom: 14,
    },
    mentorPrinciples: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10, justifyContent: "center" },
    principlePill: {
      borderWidth: 1, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 5,
    },
    principlePillText: { fontSize: 11, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.2 },

    // Sender label above the user bubble (mirrors web's "You" label)
    senderNameUser: {
      fontSize: 10, color: c.textDim,
      marginBottom: 3, marginRight: 4, letterSpacing: 0.1,
      fontFamily: "Inter_400Regular",
    },
    // User bubble — translucent glass, matches web's .bubble-user exactly
    userBubble: {
      maxWidth: "78%" as const,
      borderRadius: 22,
      borderBottomRightRadius: 6,
      paddingHorizontal: 16,
      paddingVertical: 11,
      shadowColor: c.accent,
      shadowOpacity: 0.28,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 3,
    },
    // AI message — plain text, no card, ChatGPT-style
    aiBubble: {},
    timeRowUser: {
      flexDirection: "row" as const, justifyContent: "flex-end" as const,
      alignItems: "center" as const, gap: 3, marginTop: 5,
    },
    timeUser: { fontSize: 10, color: "rgba(255,255,255,0.75)", fontFamily: "Inter_400Regular" },
    timeAI: { fontSize: 10, color: c.textDim, fontFamily: "Inter_400Regular", textAlign: "right" as const, marginTop: 6 },
    userText: { color: "#fff", fontSize: 16, lineHeight: 24, flexWrap: "wrap" as const, fontFamily: "Inter_400Regular" },

    input: {
      flex: 1,
      backgroundColor: "transparent",
      paddingHorizontal: 10, paddingTop: 11, paddingBottom: 11,
      fontSize: 15.5, maxHeight: 120, lineHeight: 21,
    },
    inputSideBtn: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", marginBottom: 3 },
    sendButton: {
      width: 42, height: 42,
      borderRadius: 21, overflow: "hidden",
      alignItems: "center", justifyContent: "center",
      shadowColor: c.accentLight,
      shadowOpacity: 0.35,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
    },
    sendDisabled: { opacity: 0.35 },
    premiumBadge: {
      flexDirection: "row" as const, alignItems: "center" as const, justifyContent: "center" as const,
      gap: 6, marginHorizontal: 14, marginBottom: 8,
      paddingVertical: 9, paddingHorizontal: 14,
      borderRadius: 999, borderWidth: 1,
      backgroundColor: "rgba(245,158,11,0.08)", borderColor: "rgba(245,158,11,0.25)",
    },
    premiumBadgeText: { fontSize: 12, fontFamily: "DMSans_700Bold", color: "#f59e0b" },
    msgCounter: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 6,
      marginHorizontal: 12, marginBottom: 4,
      borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6,
    },
    msgCounterText: { fontSize: 11, fontFamily: "DMSans_500Medium", flex: 1 },
    editBtn: { alignSelf: "flex-end", marginBottom: 2, width: 26, height: 26, borderRadius: 13, borderWidth: 1, alignItems: "center", justifyContent: "center" },
    aiDisclaimer: { fontSize: 10, lineHeight: 14, color: c.textDim, fontFamily: "Inter_400Regular" },
    aiFooter: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 6,
      marginTop: 10, paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border,
    },
    speakerBtn: { padding: 3 },

    // Diagnostic
    diagSeparator: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 8, marginBottom: 8 },
    signalsRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 5 },
    signalChip: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
    signalText: { fontSize: 9 },

    // ── Header pill ──────────────────────────────────────────────────────────────
    mentorPill: {
      flexDirection: "row" as const, alignItems: "center", gap: 8,
      paddingHorizontal: 10, paddingVertical: 6,
      borderRadius: 20, borderWidth: 1,
      maxWidth: 180, flexShrink: 1,
    },
    mentorPillName: { fontSize: 12, fontFamily: "DMSans_700Bold", letterSpacing: -0.1 },
    mentorPillBadge: { fontSize: 9, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.2 },
    iconBtn: {
      width: 36, height: 36, borderRadius: 18,
      alignItems: "center" as const, justifyContent: "center" as const,
      borderWidth: 1,
    },

    // ── Hero card ────────────────────────────────────────────────────────────────
    heroCard: {
      width: "100%" as const, borderRadius: 28, borderWidth: 1, borderColor: "rgba(0,212,126,0.35)",
      overflow: "hidden" as const, marginBottom: 26, backgroundColor: "#080E16",
      shadowColor: "#00D47E", shadowOpacity: 0.22, shadowRadius: 22, shadowOffset: { width: 0, height: 10 }, elevation: 8,
    },
    heroGlow:  { position: "absolute" as const, top: -110, right: -90, width: 280, height: 280, borderRadius: 140 },
    heroGlow2: { position: "absolute" as const, bottom: -120, left: -90, width: 240, height: 240, borderRadius: 120 },
    heroContent: { paddingHorizontal: 22, paddingTop: 28, paddingBottom: 24, alignItems: "center" as const },
    heroAvatarWrap: { width: 124, height: 124, alignItems: "center" as const, justifyContent: "center" as const, marginBottom: 18 },
    heroAvatarRing: { width: 104, height: 104, borderRadius: 52, borderWidth: 3, padding: 3, alignItems: "center" as const, justifyContent: "center" as const },
    heroAvatar: { width: 92, height: 92, borderRadius: 46 },
    heroOnline: {
      position: "absolute" as const, bottom: -2, flexDirection: "row" as const, alignItems: "center" as const, gap: 5,
      backgroundColor: "#06120D", borderRadius: 999, borderWidth: 1, borderColor: "rgba(34,197,94,0.5)",
      paddingHorizontal: 9, paddingVertical: 3,
    },
    heroOnlineDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: "#22c55e" },
    heroOnlineText: { fontSize: 10.5, fontFamily: "DMSans_800ExtraBold", color: "#86EFAC", letterSpacing: 0.3 },
    heroTitle: {
      fontSize: 28, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.8, color: "#fff",
      marginBottom: 6, textAlign: "center" as const,
    },
    heroSub: {
      fontSize: 14.5, fontFamily: "DMSans_700Bold", lineHeight: 20, color: "#00D47E",
      marginBottom: 10, textAlign: "center" as const, paddingHorizontal: 6,
    },
    heroDetail: {
      fontSize: 14, lineHeight: 21, textAlign: "center" as const, color: "rgba(255,255,255,0.72)",
      paddingHorizontal: 4,
    },
    heroIam: { fontSize: 19, fontFamily: "DMSans_800ExtraBold", color: "#00D47E", letterSpacing: -0.3, textAlign: "center" as const, marginBottom: 6 },
    heroTagline: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: "#fff", lineHeight: 22, textAlign: "center" as const, marginBottom: 10, paddingHorizontal: 4 },
    heroPromise: {
      width: "100%" as const, marginTop: 16, borderRadius: 18, borderWidth: 1, padding: 16,
      backgroundColor: "rgba(255,255,255,0.06)", borderColor: "rgba(255,255,255,0.12)",
    },
    heroPromiseTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", color: "#fff", marginBottom: 6 },
    heroPromiseText: { fontSize: 14, lineHeight: 21, color: "rgba(255,255,255,0.75)" },
    heroDecision: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 6, marginTop: 16, alignSelf: "flex-start" as const,
      borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6,
      backgroundColor: "rgba(0,212,126,0.14)", borderWidth: 1, borderColor: "rgba(0,212,126,0.4)",
    },
    heroDecisionText: { fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: "#00D47E" },
    catLabel: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.2 },
    catPrompt: { fontSize: 13, lineHeight: 18, marginTop: 2 },
    glassChip: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 5,
      borderRadius: 999, borderWidth: 1, paddingHorizontal: 11, paddingVertical: 6,
      backgroundColor: "rgba(255,255,255,0.07)", borderColor: "rgba(255,255,255,0.14)",
    },
    glassChipText: { fontSize: 12, fontFamily: "DMSans_700Bold", color: "rgba(255,255,255,0.9)" },
    principlesRow: {
      flexDirection: "row" as const, flexWrap: "wrap" as const,
      gap: 6, justifyContent: "center" as const,
    },

    // ── Context chips ────────────────────────────────────────────────────────────
    contextStrip: {
      flexDirection: "row" as const, flexWrap: "wrap" as const,
      gap: 6, padding: 12, borderTopWidth: StyleSheet.hairlineWidth,
    },
    contextChip: {
      borderRadius: 20, borderWidth: 1,
      paddingHorizontal: 10, paddingVertical: 5,
    },
    contextChipText: { fontSize: 11, fontFamily: "DMSans_500Medium" },

    // ── Suggestions ──────────────────────────────────────────────────────────────
    greetingText: {
      fontSize: 14, textAlign: "center" as const, lineHeight: 21,
      marginBottom: 20, paddingHorizontal: 8,
    },
    suggestHeader: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, alignSelf: "flex-start" as const, marginBottom: 12 },
    suggestHeaderIcon: { width: 26, height: 26, borderRadius: 8, alignItems: "center" as const, justifyContent: "center" as const },
    suggestLabel: { fontSize: 17, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.3 },
    suggestGrid: { width: "100%" as const, gap: 10 },
    suggestCard: {
      flexDirection: "row" as const, alignItems: "center" as const, gap: 12,
      borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 14,
    },
    suggestIcon: { width: 38, height: 38, borderRadius: 12, alignItems: "center" as const, justifyContent: "center" as const },
    suggestCardText: { fontSize: 14.5, lineHeight: 20, fontFamily: "DMSans_600SemiBold", flex: 1 },

    // ── Input card ───────────────────────────────────────────────────────────────
    inputCard: {
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12,
    },
    inputInner: {
      flexDirection: "row" as const, alignItems: "flex-end",
      borderWidth: 1.5, borderRadius: 26, overflow: "hidden" as const,
      paddingHorizontal: 5, paddingVertical: 5,
      shadowColor: "#000", shadowOpacity: 0.08, shadowRadius: 10, shadowOffset: { width: 0, height: 3 },
    },
    inputToolbar: {
      flexDirection: "row" as const, alignItems: "center",
      paddingHorizontal: 2, paddingTop: 9, gap: 7,
    },
    toolbarBtn: {
      flexDirection: "row" as const, alignItems: "center",
      gap: 5, paddingHorizontal: 11, paddingVertical: 6,
      borderRadius: 999, borderWidth: 1,
    },
    toolbarBtnText: { fontSize: 12, fontFamily: "DMSans_700Bold" },
  });
}

function makeMarkdownStyles(c: Colors) {
  return {
    body: {
      color: c.textSub, fontSize: 16, lineHeight: 26, flexShrink: 1,
      fontFamily: "Inter_400Regular",
      ...(Platform.OS === "web" ? { wordBreak: "break-word", overflowWrap: "break-word" } : {}),
    },
    paragraph: {
      flexShrink: 1, flexWrap: "wrap" as const, marginVertical: 4,
      fontFamily: "Inter_400Regular",
      ...(Platform.OS === "web" ? { wordBreak: "break-word", overflowWrap: "break-word" } : {}),
    },
    text: { flexShrink: 1, flexWrap: "wrap" as const, fontFamily: "Inter_400Regular" },
    heading1: {
      color: c.text, fontSize: 17, letterSpacing: -0.4,
      fontFamily: "Inter_700Bold",
      marginBottom: 8, marginTop: 14, paddingBottom: 6,
      borderBottomWidth: 1.5, borderBottomColor: c.accentLight,
    },
    heading2: {
      color: c.text, fontSize: 15, letterSpacing: -0.2,
      fontFamily: "Inter_700Bold",
      marginBottom: 6, marginTop: 12,
    },
    heading3: {
      color: c.accentLight, fontSize: 12,
      fontFamily: "Inter_600SemiBold",
      marginBottom: 4, marginTop: 8, letterSpacing: 0.5, textTransform: "uppercase" as const,
    },
    strong: { color: c.text, fontWeight: "700" as const, fontFamily: "Inter_700Bold" },
    em: { color: c.accentLight, fontStyle: "italic" as const, fontFamily: "Inter_400Regular" },
    bullet_list: { marginVertical: 6, flexShrink: 1 },
    ordered_list: { marginVertical: 6, flexShrink: 1 },
    list_item: { color: c.textSub, fontSize: 16, lineHeight: 26, flexShrink: 1, marginVertical: 2, fontFamily: "Inter_400Regular" },
    code_inline: {
      backgroundColor: c.accentLight + "1a", color: c.accentLight,
      borderRadius: 5, paddingHorizontal: 6, fontSize: 12.5,
      fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    },
    fence: {
      backgroundColor: c.bgRaised ?? c.card,
      borderRadius: 12, padding: 14,
      marginVertical: 8, borderWidth: 1, borderColor: c.border,
    },
    code_block: {
      color: c.text, fontSize: 13, lineHeight: 22,
      fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    },
    table: { marginVertical: 0 },
    thead: { backgroundColor: c.accent + "28" },
    th: {
      color: c.accentLight, fontFamily: "DMSans_700Bold",
      paddingHorizontal: 14, paddingVertical: 11,
      fontSize: 12, letterSpacing: 0.4,
      minWidth: 120,
      borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: c.border,
    },
    td: {
      color: c.textSub,
      paddingHorizontal: 14, paddingVertical: 10,
      fontSize: 14.5, lineHeight: 22,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border,
      minWidth: 120,
      borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: c.border,
    },
    tr: {},
    blockquote: {
      borderLeftWidth: 3, borderLeftColor: c.accentLight,
      backgroundColor: c.accentLight + "0d",
      paddingLeft: 12, paddingVertical: 8,
      marginVertical: 6, borderRadius: 4,
    },
    hr: { borderColor: c.border, marginVertical: 12, height: StyleSheet.hairlineWidth },
    link: { color: c.accentLight, textDecorationLine: "underline" as const },
  };
}
