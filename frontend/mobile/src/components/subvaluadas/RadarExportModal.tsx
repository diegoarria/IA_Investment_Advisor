// Nuvos Radar Reports — export modal, Mobile (2026-12-16). Mirrors Web's
// RadarExportModal.tsx (frontend/web/src/components/subvaluadas/
// RadarExportModal.tsx) one-for-one in behavior: same 3 formats, same
// Premium gate (backend independently re-verifies on every real call —
// this modal's own check is a UX convenience, never the only
// protection), same "never fake success when Google Sheets export
// isn't configured yet" honesty.
//
// Platform difference: Web triggers a normal browser download; Mobile
// downloads the file into the app's cache dir (radarExportApi in
// lib/api.ts, via expo-file-system/legacy — the same import
// ExplainButton.tsx/VoiceCallModal.tsx already use for this SDK) and
// hands it to the OS's native share/save sheet via expo-sharing, which
// is how a file actually leaves a sandboxed mobile app (there is no
// mobile equivalent of a browser's Content-Disposition download).
import React, { useState } from "react";
import { Modal, View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, Linking } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Sharing from "expo-sharing";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../lib/ThemeContext";
import { useSubscriptionStore, hasPremiumAccess } from "../../lib/subscriptionStore";
import { radarExportApi } from "../../lib/api";

type ExportFormat = "xlsx" | "pptx" | "google";
type FormatState = "idle" | "loading" | "error";

interface Props {
  visible: boolean;
  onClose: () => void;
  ticker: string;
  lang: string;
}

export default function RadarExportModal({ visible, onClose, ticker, lang }: Props) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const [states, setStates] = useState<Record<ExportFormat, FormatState>>({ xlsx: "idle", pptx: "idle", google: "idle" });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const setState = (fmt: ExportFormat, s: FormatState) => setStates((prev) => ({ ...prev, [fmt]: s }));
  const anyLoading = states.xlsx === "loading" || states.pptx === "loading" || states.google === "loading";

  async function exportFile(format: "xlsx" | "pptx") {
    if (!isPremium || anyLoading) return;
    setState(format, "loading");
    setErrorMsg(null);
    try {
      const uri = format === "xlsx"
        ? await radarExportApi.downloadXlsx(ticker, lang)
        : await radarExportApi.downloadPptx(ticker, lang);
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri);
      }
      setState(format, "idle");
    } catch (e: any) {
      setState(format, "error");
      setErrorMsg(e?.status === 403 || e?.message === "premium_required"
        ? t("radarExportModal.errorPremiumRequired")
        : t("radarExportModal.errorGeneric"));
    }
  }

  async function exportGoogleSheets() {
    if (!isPremium || anyLoading) return;
    setState("google", "loading");
    setErrorMsg(null);
    try {
      const status = await radarExportApi.googleStatus();
      if (!status.data?.configured) {
        setState("google", "error");
        setErrorMsg(t("radarExportModal.googleNotConfigured"));
        return;
      }
      const start = await radarExportApi.googleOauthStartUrl(ticker, lang);
      const authUrl = start.data?.authorization_url;
      if (!authUrl) throw new Error("no_auth_url");
      await Linking.openURL(authUrl);
      setState("google", "idle");
    } catch {
      setState("google", "error");
      setErrorMsg(t("radarExportModal.googleError"));
    }
  }

  const options: { key: ExportFormat; icon: keyof typeof Ionicons.glyphMap; label: string; description: string; action: () => void }[] = [
    { key: "xlsx", icon: "grid-outline", label: t("radarExportModal.xlsxLabel"), description: t("radarExportModal.xlsxDescription"), action: () => exportFile("xlsx") },
    { key: "pptx", icon: "easel-outline", label: t("radarExportModal.pptxLabel"), description: t("radarExportModal.pptxDescription"), action: () => exportFile("pptx") },
    { key: "google", icon: "share-social-outline", label: t("radarExportModal.googleLabel"), description: t("radarExportModal.googleDescription"), action: exportGoogleSheets },
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: colors.text }]}>{t("radarExportModal.title")} — {ticker}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={20} color={colors.textSub} />
            </TouchableOpacity>
          </View>

          {options.map((opt) => {
            const state = states[opt.key];
            return (
              <TouchableOpacity
                key={opt.key}
                onPress={opt.action}
                disabled={!isPremium || anyLoading}
                style={[styles.optionRow, { backgroundColor: colors.bgRaised, borderColor: colors.border, opacity: !isPremium || anyLoading ? 0.6 : 1 }]}
              >
                <Ionicons name={opt.icon} size={22} color={isPremium ? colors.accent : colors.textSub} />
                <View style={{ flex: 1, marginLeft: 12 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={[styles.optionLabel, { color: colors.text }]}>{opt.label}</Text>
                    {!isPremium && <Ionicons name="lock-closed" size={12} color={colors.textSub} />}
                  </View>
                  <Text style={[styles.optionDescription, { color: colors.textSub }]}>{opt.description}</Text>
                </View>
                {state === "loading" ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Ionicons name="download-outline" size={18} color={colors.textSub} />
                )}
              </TouchableOpacity>
            );
          })}

          {!isPremium && (
            <Text style={[styles.footerNote, { color: colors.textSub }]}>{t("radarExportModal.premiumOnly")}</Text>
          )}
          {errorMsg && (
            <Text style={[styles.footerNote, { color: "#ef4444" }]}>{errorMsg}</Text>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(2,12,6,0.72)", justifyContent: "flex-end" },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, padding: 20, paddingBottom: 32, gap: 10 },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  title: { fontSize: 17, fontWeight: "800" },
  optionRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 16, padding: 14 },
  optionLabel: { fontSize: 14, fontWeight: "700" },
  optionDescription: { fontSize: 11.5, marginTop: 2 },
  footerNote: { fontSize: 11.5, textAlign: "center", marginTop: 6 },
});
