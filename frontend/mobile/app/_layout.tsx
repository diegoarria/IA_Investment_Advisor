import { GestureHandlerRootView } from "react-native-gesture-handler";
import ShareIntentHandler from "../src/components/ShareIntentHandler";
import { Stack, usePathname, useGlobalSearchParams, router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View, Platform, Modal, Text, TouchableOpacity, StyleSheet, Alert, Linking } from "react-native";
import { Component, useEffect, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { PostHogProvider } from "posthog-react-native";
import { posthog } from "../src/config/posthog";
import { useFonts } from "expo-font";
import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
  DMSans_800ExtraBold,
} from "@expo-google-fonts/dm-sans";
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from "@expo-google-fonts/inter";
import { ThemeProvider, useTheme } from "../src/lib/ThemeContext";
import { LanguageProvider } from "../src/lib/LanguageContext";
import Sidebar from "../src/components/Sidebar";
import { useSubscriptionStore, hasPremiumAccess } from "../src/lib/subscriptionStore";
import PaywallModal from "../src/components/PaywallModal";
import DeleteAccountModal from "../src/components/DeleteAccountModal";
import WelcomeCard from "../src/components/WelcomeCard";
import PhoneNumberPromptCard from "../src/components/PhoneNumberPromptCard";
import * as Notifications from "expo-notifications";
import { configureRevenueCat } from "../src/lib/revenuecat";
import { usePaywallModalGuard, whenModalGuardClear } from "../src/lib/paywallModalGuard";
import { decidePushPromptAction } from "../src/lib/pushPermissionPrompt";
import { navigateForNotificationData } from "../src/lib/notificationNav";

// Module-level, not inside a component — must run exactly once, before any
// screen can call rcLogIn()/purchasePlan(), and must survive RootLayout
// remounts (Fast Refresh, StrictMode double-invoke) without reconfiguring.
configureRevenueCat();

const HIDE_SIDEBAR_ROUTES = ["/", "/onboarding"];


function TrialExpiredModal() {
  const { colors } = useTheme();
  const subStore = useSubscriptionStore();
  const [visible, setVisible] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  // iOS can't safely present two native Modals at once (see
  // paywallModalGuard.ts) — PaywallModal/PricingModal/UpsellModal are used
  // across ~19 screens, any of which can already be open when this global
  // modal's own condition flips true. Defer showing (and close immediately
  // if already shown) whenever another one is up; resume nagging once it's
  // the only one left.
  const anyOtherModalOpen = usePaywallModalGuard((s) => s.openCount > 0);

  useEffect(() => {
    // hasFetchedStatus guards against judging on stale/default state: when a
    // trial just started, trialStartDate is set optimistically (see
    // startTrialIfNeeded in subscriptionStore.ts) before the server
    // confirms `tier`, so without this a brand-new trial user could
    // momentarily see "your trial expired" — exactly the flicker reported.
    if (!subStore.hasFetchedStatus) return;
    const trialStarted = subStore.trialStartDate !== null;
    const expired = trialStarted && !hasPremiumAccess(subStore);
    // Also clears the modal if a later fetch reveals the user is actually
    // still premium (e.g. the first read raced an in-flight trial-start
    // reconciliation) — this must never get stuck showing "expired" once
    // the real status comes back active.
    setVisible(expired && !anyOtherModalOpen);
  }, [subStore.trialStartDate, subStore.tier, subStore.hasFetchedStatus, anyOtherModalOpen]);

  // Never conditionally unmount <Modal> itself (e.g. `if (!visible) return
  // null` around this whole tree) — RN's native Modal presentation doesn't
  // get a chance to dismiss cleanly when its React component is yanked out
  // mid-transition (exactly what happened tapping "Activar Premium": visible
  // flips false and paywallOpen flips true in the same batch), leaving an
  // invisible native modal still intercepting every touch. Keep this always
  // mounted once rendered and let <Modal visible={...}> own its own exit.
  return (
    <>
      <Modal visible={visible && !paywallOpen} transparent animationType="fade" onRequestClose={() => setVisible(false)}>
        <View style={s.overlay}>
          <View style={[s.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={{ fontSize: 40, textAlign: "center", marginBottom: 12 }}>⏰</Text>
            <Text style={[s.title, { color: colors.text }]}>Tu prueba Premium terminó</Text>
            <Text style={[s.body, { color: colors.textMuted }]}>
              Tuviste 30 días de acceso completo. Activa Premium para seguir usando el Arthur ilimitado, análisis avanzado de portafolio, Stress Test completo y más.
            </Text>
            <TouchableOpacity
              style={[s.btn, { backgroundColor: "#f59e0b" }]}
              onPress={() => { setVisible(false); setPaywallOpen(true); }}
            >
              <Text style={{ color: "white", fontFamily: "DMSans_800ExtraBold", fontSize: 15 }}>Activar Premium</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setVisible(false)} style={{ marginTop: 12 }}>
              <Text style={{ color: colors.textDim, fontSize: 13 }}>Ahora no</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <PaywallModal
        visible={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        reason="Activa Premium para acceso ilimitado a todas las funciones."
      />
    </>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", alignItems: "center", justifyContent: "center", padding: 28 },
  card: { borderRadius: 20, borderWidth: 1, padding: 24, width: "100%", alignItems: "center" },
  title: { fontSize: 20, fontFamily: "DMSans_800ExtraBold", textAlign: "center", marginBottom: 10 },
  body: { fontSize: 14, textAlign: "center", lineHeight: 21, marginBottom: 20 },
  btn: { borderRadius: 14, paddingHorizontal: 32, paddingVertical: 14, width: "100%", alignItems: "center" },
});

function AppStack() {
  const { colors, isDark } = useTheme();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const previousPathname = useRef<string | undefined>(undefined);
  const startTrialIfNeeded = useSubscriptionStore((s) => s.startTrialIfNeeded);
  // Apple rejection (Guideline 4.5.4, 2026-11-14): registerPushToken() ran on
  // every pathname change, so its rationale/settings Alert re-appeared on
  // every single screen navigation until the user gave in and granted the
  // permission — indistinguishable, from the outside, from the app
  // requiring push to function. Notifications must only ever be asked for
  // once per app session; a user who wants to enable them later already has
  // a manual path via Profile > Notifications.
  const pushPromptShownRef = useRef(false);

  useEffect(() => {
    if (previousPathname.current !== pathname) {
      posthog.screen(pathname, { previous_screen: previousPathname.current ?? null, ...params });
      previousPathname.current = pathname;
    }
  }, [pathname, params]);

  useEffect(() => {
    const inApp = !HIDE_SIDEBAR_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/"));
    if (inApp) {
      startTrialIfNeeded();
      // registerPushToken() itself decides whether to actually show
      // anything (decidePushPromptAction) and flips pushPromptShownRef —
      // called every navigation, but a no-op after the first ask.
      registerPushToken();
    }
  }, [pathname]);

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      try {
      const data = response.notification.request.content.data as Record<string, unknown> | undefined;
      // Routing logic lives in notificationNav.ts, shared with the in-app
      // Notifications tab tap handler — see its own comment for why
      // (de-duplication + the same malformed-%/decodeURIComponent guard).
      navigateForNotificationData(data);
      } catch (err) {
        // Runs inside a native event-listener callback, not a React render
        // — AppErrorBoundary can't catch anything thrown here. A malformed
        // deep link must never crash/hang the app; worst case the tap does
        // nothing instead.
        posthog.capture("notification_deeplink_failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
    return () => sub.remove();
  }, []);

  const registerPushToken = async () => {
    if (Platform.OS === "web") return;
    try {
      const { status: existing } = await Notifications.getPermissionsAsync();
      let finalStatus = existing;

      // decidePushPromptAction is the single source of truth for whether to
      // show anything at all — see pushPermissionPrompt.ts for why this is
      // a separate, unit-tested module (Guideline 4.5.4 rejection root
      // cause: this used to run unconditionally on every navigation).
      const action = decidePushPromptAction(existing, pushPromptShownRef.current);
      pushPromptShownRef.current = true;

      if (action === "show_rationale") {
        // Wait for anything already holding the guard (e.g. FirstActionModal,
        // mounted unconditionally in chat.tsx, could already be up if the
        // user's first in-app screen is chat) to close, then claim it
        // ourselves for as long as this native Alert is on screen — Apple
        // rejected 1.0 builds 47-49 for the app going unresponsive right
        // after this prompt, which traced to exactly this class of
        // collision (two native presentations racing each other).
        await new Promise<void>((resolve) => { whenModalGuardClear(resolve); });
        usePaywallModalGuard.getState().claim();
        // Show rationale before triggering the system dialog
        try {
          await new Promise<void>((resolve) => {
            Alert.alert(
              "Mantente informado",
              "Activa las notificaciones para recibir alertas de tus posiciones, oportunidades de mercado y mensajes de tu mentor.",
              [
                { text: "Ahora no", style: "cancel", onPress: () => resolve() },
                {
                  text: "Activar",
                  onPress: async () => {
                    // If requestPermissionsAsync ever throws here, resolve()
                    // would never run — leaving this Promise (and the guard
                    // claimed above) stuck forever, permanently blocking
                    // TrialExpiredModal for the rest of the session.
                    try {
                      const { status } = await Notifications.requestPermissionsAsync();
                      finalStatus = status;
                    } finally {
                      resolve();
                    }
                  },
                },
              ]
            );
          });
        } finally {
          usePaywallModalGuard.getState().release();
        }
      } else if (action === "show_settings_hint") {
        // The OS won't show its permission dialog again once denied —
        // the only way back is the device Settings app. No need to claim
        // the guard here: Alert.alert's onPress handlers below aren't
        // awaited, so this call returns (and releases nothing to hold)
        // almost immediately — the brief window is accepted as-is.
        Alert.alert(
          "Notificaciones desactivadas",
          "Activa las notificaciones para Nuvos desde los ajustes de tu teléfono para recibir alertas de tus posiciones y del mercado.",
          [
            { text: "Ahora no", style: "cancel" },
            { text: "Abrir ajustes", onPress: () => Linking.openSettings() },
          ]
        );
        return;
      } else if (action === "skip") {
        return;
      }

      if (finalStatus !== "granted") {
        posthog.capture("notification_permission_denied");
        return;
      }
      posthog.capture("notification_permission_granted");
      const tokenData = await Notifications.getExpoPushTokenAsync({
        projectId: "11c4956f-5fff-4fb2-9128-210b504a43b5",
      });
      const { default: api } = await import("../src/lib/api");
      await api.post("/api/sync/push-token", { token: tokenData.data });
      posthog.capture("push_token_registered");
    } catch (err) {
      // Registration failures were previously swallowed silently, making
      // "push never arrives" undiagnosable from telemetry alone.
      posthog.capture("push_token_registration_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const showSidebar = !HIDE_SIDEBAR_ROUTES.some(
    (r) => pathname === r || pathname.startsWith(r + "/")
  );

  const stackScreens = (
    <Stack
      initialRouteName="index"
      screenOptions={{
        headerStyle: { backgroundColor: colors.card },
        headerTintColor: colors.text,
        contentStyle: { backgroundColor: colors.bg },
        headerShown: Platform.OS !== "web",
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="onboarding" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="stock/[ticker]" options={{ headerShown: false }} />
      <Stack.Screen name="earnings" options={{ headerShown: false }} />
      <Stack.Screen name="subvaluadas" options={{ headerShown: false }} />
      {/* Fase 9C's Explorador de ETFs — had its own nested _layout.tsx
          (headerShown: false for index/[ticker]/compare) but was never
          registered here, unlike every sibling top-level route, so the
          outer stack's default header would show above it. Completing the
          Ruta ETF wiring (onboarding Stage E), not a new screen. */}
      <Stack.Screen name="etf" options={{ headerShown: false }} />
      <Stack.Screen name="plus" options={{ headerShown: false }} />
      <Stack.Screen name="morning-brief" options={{ headerShown: false }} />
      {/* Own header with a real back button (RitualHeader) — the default one showed raw route names. */}
      <Stack.Screen name="weekly-ritual" options={{ headerShown: false }} />
      <Stack.Screen name="journal" options={{ headerShown: false }} />
      <Stack.Screen name="wrapped" options={{ headerShown: false }} />
      <Stack.Screen name="monthly-report" options={{ headerShown: false }} />
      <Stack.Screen
        name="profile/edit"
        options={{
          headerTitle: "Editar perfil",
          headerShown: true,
          presentation: "modal",
        }}
      />
      <Stack.Screen
        name="profile/financial"
        options={{
          headerTitle: "Perfil financiero",
          headerShown: true,
          presentation: "modal",
        }}
      />
      <Stack.Screen
        name="library"
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen name="vault" options={{ headerShown: false }} />
    </Stack>
  );

  if (Platform.OS === "web") {
    return (
      <View style={{ flex: 1, flexDirection: showSidebar ? "row" : "column", backgroundColor: colors.bg }}>
        <StatusBar style={isDark ? "light" : "dark"} />
        {showSidebar && <Sidebar />}
        <View style={{ flex: 1, overflow: "hidden" }}>
          {stackScreens}
        </View>
        <DeleteAccountModal />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {/* backgroundColor dropped (SDK 57 upgrade, 2026-09-13): Android
          edge-to-edge makes the status bar transparent-only now, so the
          prop no longer exists on StatusBarProps — the container View's
          own backgroundColor already shows through identically. */}
      <StatusBar style={isDark ? "light" : "dark"} />
      {stackScreens}
      {showSidebar && <Sidebar />}
      <TrialExpiredModal />
      <DeleteAccountModal />
      <WelcomeCard />
      {/* Never over login/onboarding: those routes hide the sidebar, and a stale
          persisted profile without a phone made this modal (+ number pad) cover the
          login screen (2026-09-23 bug report). */}
      {showSidebar && <PhoneNumberPromptCard />}
      {/* Share-sheet import from the broker's app (only inside the app, logged in). */}
      {showSidebar && <ShareIntentHandler />}
    </View>
  );
}

// No Error Boundary existed anywhere in the app (confirmed by audit) — any
// uncaught render-time exception (a malformed API response shape feeding a
// render path, a third-party lib throwing) white-screened/froze the app
// with zero recovery and zero telemetry, the same user-visible signature
// Apple rejects as "unresponsive." This is the last-resort net below
// everything else (fonts, providers, AppStack and its globally-mounted
// modals): it cannot fix the underlying bug, but it turns a frozen app into
// a recoverable screen with a retry button.
class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    posthog.capture("app_render_error", {
      error: error.message,
      stack: info.componentStack?.slice(0, 500) ?? null,
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={{ flex: 1, backgroundColor: "#0f1117", alignItems: "center", justifyContent: "center", gap: 16, padding: 24 }}>
          <Text style={{ color: "#fff", fontSize: 20, fontFamily: "DMSans_800ExtraBold", textAlign: "center" }}>Algo salió mal</Text>
          <Text style={{ color: "rgba(255,255,255,0.7)", fontSize: 14, textAlign: "center", lineHeight: 20 }}>
            Nuvos tuvo un error inesperado. Puedes intentar de nuevo o cerrar y volver a abrir la app.
          </Text>
          <TouchableOpacity
            onPress={() => this.setState({ hasError: false })}
            style={{ backgroundColor: "#00d47e", borderRadius: 14, paddingHorizontal: 28, paddingVertical: 14 }}
          >
            <Text style={{ color: "#000", fontFamily: "DMSans_800ExtraBold", fontSize: 15 }}>Reintentar</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    DMSans_400Regular,
    DMSans_500Medium,
    DMSans_600SemiBold,
    DMSans_700Bold,
    DMSans_800ExtraBold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded) {
      // @ts-ignore
      Text.defaultProps = Text.defaultProps ?? {};
      // @ts-ignore
      Text.defaultProps.style = [{ fontFamily: "DMSans_400Regular" }];
    }
  }, [fontsLoaded]);

  if (!fontsLoaded) {
    return (
      <View style={{ flex: 1, backgroundColor: "#0f1117", alignItems: "center", justifyContent: "center", gap: 16 }}>
        <Text style={{ color: "#fff", fontSize: 26, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.5 }}>Nuvos AI</Text>
        <Text style={{ color: "#00d47e", fontSize: 14, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.3 }}>
          Con Nuvos, invierte sin miedo.
        </Text>
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <PostHogProvider
        client={posthog}
        autocapture={{
          captureScreens: false,
          captureTouches: true,
          propsToCapture: ["testID"],
          maxElementsCaptured: 20,
        }}
      >
        <ThemeProvider>
          <LanguageProvider>
            <AppErrorBoundary>
              <AppStack />
            </AppErrorBoundary>
          </LanguageProvider>
        </ThemeProvider>
      </PostHogProvider>
    </GestureHandlerRootView>
  );
}
