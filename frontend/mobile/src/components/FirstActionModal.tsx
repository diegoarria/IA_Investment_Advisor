import React, { useEffect } from "react";
import { View, Text, TouchableOpacity, Modal, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../lib/ThemeContext";
import { useAppStore } from "../lib/profileStore";
import { usePaywallModalGuard } from "../lib/paywallModalGuard";

const getActions = (t: TFunction) => [
  {
    icon:  "bar-chart-outline" as const,
    color: "#22c55e",
    title: t("firstActionModal.actions.portfolio.title"),
    desc:  t("firstActionModal.actions.portfolio.desc"),
    route: "/(tabs)/portfolio" as const,
  },
  {
    icon:  "school-outline" as const,
    color: "#8b5cf6",
    title: t("firstActionModal.actions.learn.title"),
    desc:  t("firstActionModal.actions.learn.desc"),
    route: "/(tabs)/learn" as const,
  },
  {
    icon:  "chatbubble-ellipses-outline" as const,
    color: "#0ea5e9",
    title: t("firstActionModal.actions.chat.title"),
    desc:  t("firstActionModal.actions.chat.desc"),
    route: null,
  },
] as const;

export default function FirstActionModal() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const profile           = useAppStore((s) => s.profile);
  const hasSeenFirstAction = useAppStore((s) => s.hasSeenFirstAction);
  const markFirstActionSeen = useAppStore((s) => s.markFirstActionSeen);

  // Mounted unconditionally in chat.tsx — if a user's first in-app screen
  // after login is chat rather than home, this could otherwise become
  // eligible to show at the exact same moment the push-permission Alert
  // fires (app/_layout.tsx's registerPushToken), racing a second native
  // presentation against it (the same Apple-rejection bug class as
  // StreakMilestoneModal/showDuoModal — see paywallModalGuard.ts). Deferred
  // while any other guarded modal/Alert is up; claims the guard itself
  // once visible so the push Alert's own wait (registerPushToken) defers
  // the other way too. Doesn't change *whether* or *what* this shows —
  // only whether it can show in the exact same instant as something else.
  const eligible = !!profile && !hasSeenFirstAction;
  const anyOtherModalOpen = usePaywallModalGuard((s) => s.openCount > 0);
  const visible = eligible && !anyOtherModalOpen;

  useEffect(() => {
    if (!visible) return;
    usePaywallModalGuard.getState().claim();
    return () => usePaywallModalGuard.getState().release();
  }, [visible]);

  const firstName = profile?.name.split(" ")[0];
  const ACTIONS = getActions(t);

  // Never conditionally unmount <Modal> itself (e.g. `if (!visible) return
  // null` around this whole tree) — RN's native Modal presentation doesn't
  // get a chance to dismiss cleanly when its React component is yanked out
  // mid-transition, leaving an invisible native modal still intercepting
  // every touch (same class of bug fixed in PhoneNumberPromptCard /
  // TrialExpiredModal). Keep this always mounted and let
  // <Modal visible={...}> own its own exit.
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={markFirstActionSeen}>
      <View style={s.overlay}>
        {profile && (
          <View style={[s.card, { backgroundColor: colors.card, borderColor: colors.border }]}>

            {/* Header */}
            <View style={s.header}>
              <Text style={s.emoji}>👋</Text>
              <Text style={[s.title, { color: colors.text }]}>{t("firstActionModal.greeting", { name: firstName })}</Text>
              <Text style={[s.subtitle, { color: colors.textMuted }]}>
                {t("firstActionModal.subtitle")}
              </Text>
            </View>

            {/* Action buttons */}
            <View style={s.actions}>
              {ACTIONS.map((a) => (
                <TouchableOpacity
                  key={a.title}
                  style={[s.actionBtn, { backgroundColor: a.color + "12", borderColor: a.color + "40" }]}
                  activeOpacity={0.75}
                  onPress={() => {
                    markFirstActionSeen();
                    if (a.route) router.navigate(a.route);
                  }}
                >
                  <View style={[s.iconBox, { backgroundColor: a.color + "20" }]}>
                    <Ionicons name={a.icon} size={22} color={a.color} />
                  </View>
                  <View style={s.actionText}>
                    <Text style={[s.actionTitle, { color: colors.text }]}>{a.title}</Text>
                    <Text style={[s.actionDesc,  { color: colors.textMuted }]}>{a.desc}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.textDim} />
                </TouchableOpacity>
              ))}
            </View>

            <TouchableOpacity onPress={markFirstActionSeen} style={s.skip}>
              <Text style={[s.skipText, { color: colors.textDim }]}>{t("firstActionModal.skip")}</Text>
            </TouchableOpacity>

          </View>
        )}
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    borderRadius: 24,
    borderWidth: 1,
    padding: 24,
    gap: 20,
  },
  header:   { alignItems: "center", gap: 6 },
  emoji:    { fontSize: 40 },
  title:    { fontSize: 24, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.5 },
  subtitle: { fontSize: 14, textAlign: "center" },

  actions: { gap: 10 },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
  },
  iconBox: {
    width: 44, height: 44, borderRadius: 12,
    alignItems: "center", justifyContent: "center",
    flexShrink: 0,
  },
  actionText: { flex: 1, gap: 2 },
  actionTitle: { fontSize: 14, fontFamily: "DMSans_700Bold" },
  actionDesc:  { fontSize: 12, lineHeight: 17 },

  skip:     { alignItems: "center", paddingTop: 4 },
  skipText: { fontSize: 13 },
});
