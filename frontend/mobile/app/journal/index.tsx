import React, { useEffect, useState } from "react";
import {
  View, Text, TouchableOpacity, ScrollView, SafeAreaView, ActivityIndicator,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { useSubscriptionStore, hasPremiumAccess } from "../../src/lib/subscriptionStore";
import { researchEngineApi } from "../../src/lib/api";
import PaywallModal from "../../src/components/PaywallModal";
import MobileDecisionDiary from "../../src/components/MobileDecisionDiary";
import MobileInvestmentGraph from "../../src/components/MobileInvestmentGraph";

// Fase 3C (Financial Intelligence Graph) — "Tus tesis" list screen, split
// out of the single journal.tsx that used to hold both the list and the
// full inline edit/review UI per row. The per-ticker detail (edit, review,
// version history, Thesis vs. Reality) now lives in ./[ticker].tsx —
// mirrors the app/etf/ folder's index + [ticker] split. No new thesis
// system, no new financial logic — same researchEngineApi as before.

interface MyThesisRow {
  ticker: string;
  version: number;
  thesis_summary: string;
  created_at: string;
}

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function ThesisListRow({ thesis, locale, colors }: { thesis: MyThesisRow; locale: string; colors: any }) {
  const { t } = useTranslation();
  return (
    <TouchableOpacity
      onPress={() => router.push(`/journal/${thesis.ticker}` as any)}
      style={{
        flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10,
        borderRadius: 14, padding: 13, backgroundColor: colors.bgRaised,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{thesis.ticker}</Text>
        <Text style={{ fontSize: 10, color: colors.textMuted, marginTop: 1 }}>
          {t("investmentJournal.theses.version", { version: thesis.version })}
          {"  ·  "}
          {t("investmentJournal.theses.lastUpdated", { date: formatDate(thesis.created_at, locale) })}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </TouchableOpacity>
  );
}

export default function JournalListScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const subStore = useSubscriptionStore();
  const isPremium = hasPremiumAccess(subStore);

  const [paywallOpen, setPaywallOpen] = useState(false);
  const [theses, setTheses] = useState<MyThesisRow[]>([]);
  const [thesesLoading, setThesesLoading] = useState(true);

  useEffect(() => {
    if (!isPremium) { setThesesLoading(false); return; }
    let cancelled = false;
    researchEngineApi.getAllMyTheses()
      .then((res: any) => { if (!cancelled) setTheses(res.data?.theses ?? []); })
      .catch(() => { if (!cancelled) setTheses([]); })
      .finally(() => { if (!cancelled) setThesesLoading(false); });
    return () => { cancelled = true; };
  }, [isPremium]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 }}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="chevron-back" size={22} color={colors.text} /></TouchableOpacity>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Ionicons name="create-outline" size={18} color={colors.accentLight} />
          <View>
            <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("investmentJournal.title")}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 1 }}>{t("investmentJournal.subtitle")}</Text>
          </View>
        </View>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 16 }}>
        {/* Tus tesis */}
        <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}>
          <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("investmentJournal.theses.title")}</Text>
          <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2, marginBottom: 12 }}>{t("investmentJournal.theses.subtitle")}</Text>

          {!isPremium ? (
            <TouchableOpacity onPress={() => setPaywallOpen(true)}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>
                {t("investmentJournal.theses.premiumRequired")}
              </Text>
            </TouchableOpacity>
          ) : thesesLoading ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8 }}>
              <ActivityIndicator size="small" color={colors.textMuted} />
              <Text style={{ fontSize: 12.5, color: colors.textMuted }}>{t("investmentJournal.theses.loading")}</Text>
            </View>
          ) : theses.length === 0 ? (
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <Text style={{ flex: 1, fontSize: 12.5, color: colors.textMuted }}>{t("investmentJournal.theses.empty")}</Text>
              <TouchableOpacity onPress={() => router.push("/subvaluadas" as any)} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("investmentJournal.theses.goResearch")}</Text>
                <Ionicons name="chevron-forward" size={13} color={colors.accentLight} />
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              {theses.map((thesis) => (
                <ThesisListRow key={thesis.ticker} thesis={thesis} locale={i18n.language} colors={colors} />
              ))}
            </View>
          )}
        </View>

        {/* Fortalezas y Puntos Ciegos — promovido desde /profile */}
        <MobileDecisionDiary isPremium={isPremium} onUpgrade={() => setPaywallOpen(true)} />

        {/* Bitácora — Investment Graph — promovido desde /profile */}
        <MobileInvestmentGraph isPremium={isPremium} onUpgrade={() => setPaywallOpen(true)} />
      </ScrollView>

      <PaywallModal visible={paywallOpen} onClose={() => setPaywallOpen(false)} />
    </SafeAreaView>
  );
}
