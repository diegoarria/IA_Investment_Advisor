import React, { useState, useEffect } from "react";
import {
  View, Text, TouchableOpacity, Modal, StyleSheet,
  Linking, ScrollView, ActivityIndicator, Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { posthog } from "../config/posthog";
import { useTheme } from "../lib/ThemeContext";
import { useBillingPricing, fmtMxn } from "../lib/billingPricing";
import { useSubscribeCheckout } from "../lib/useSubscribeCheckout";
import { usePaywallModalGuard } from "../lib/paywallModalGuard";
import { isRevenueCatSupported, restorePurchases } from "../lib/revenuecat";
import { useSubscriptionStore } from "../lib/subscriptionStore";

const getHeroFeatures = (t: TFunction): string[] => [
  t("paywallModal.heroFeature1"),
  t("paywallModal.heroFeature2"),
  t("paywallModal.heroFeature3"),
  t("paywallModal.heroFeature4"),
  t("paywallModal.heroFeature5"),
];

const getDuoFeatures = (t: TFunction): string[] =>
  t("pricingModal.duoFeatures", { returnObjects: true }) as string[];

interface Props { visible: boolean; onClose: () => void; reason?: string }

// Diego, 2026-08-30: rewritten to match PricingModal's (Productos) design
// language almost exactly — same plan toggle, same card styling — instead
// of its own single-plan hero layout. Two differences from PricingModal on
// purpose: (1) no Free card here, since whoever sees this modal is already
// on Free — showing "Free · tu plan actual" would just be wasted space on
// their own tier; (2) Premium's feature list is 5 curated high-value
// bullets + a closing "y muchas funcionalidades más" line instead of
// PricingModal's full checklist — this modal interrupts a locked feature,
// it isn't the place someone goes to compare every included feature (that
// stays PricingModal's job, unchanged).
export default function PaywallModal({ visible, onClose, reason }: Props) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [plan, setPlan] = useState<"monthly" | "yearly">("monthly");
  // Diego, 2026-10-28: real purchase restored, same Stripe Checkout as
  // PricingModal — see that file's comment on Apple 3.1.1. Duo stays
  // informational (manageOnWeb), out of scope for now.
  const { subscribe, subscribing, subscribeDuo, subscribingDuo } = useSubscribeCheckout();
  const fetchStatus = useSubscriptionStore((s) => s.fetchStatus);
  const [restoring, setRestoring] = useState(false);

  // Apple requires Restore Purchases reachable from every purchase screen,
  // not just PricingModal — a user who already bought (reinstall, new
  // device, App Review's own sandbox tester) must be able to restore from
  // HERE too, not be forced to find the other screen first.
  const handleRestore = async () => {
    if (restoring) return;
    setRestoring(true);
    try {
      const result = await restorePurchases();
      if (result.status === "error") {
        Alert.alert(t("pricingModal.errorTitle"), t("pricingModal.paymentError"));
      } else if (result.status === "ok") {
        await fetchStatus();
        Alert.alert(t("pricingModal.restoreDoneTitle"), t("pricingModal.restoreDoneBody"));
      } else {
        // "unavailable" (RevenueCat misconfigured) fell through both
        // branches — the button just reverted from "Restaurando…" with
        // zero feedback, looking like the tap did nothing.
        Alert.alert(t("pricingModal.errorTitle"), t("pricingModal.paymentError"));
      }
    } finally {
      setRestoring(false);
    }
  };

  const HERO_FEATURES = getHeroFeatures(t);
  const DUO_FEATURES = getDuoFeatures(t);

  useEffect(() => {
    if (visible) posthog.capture("paywall_viewed", { reason: reason ?? null });
  }, [visible]);

  // See paywallModalGuard.ts — claim while presented so the global
  // TrialExpiredModal defers itself instead of stacking a second native
  // Modal on top of this one.
  useEffect(() => {
    if (!visible) return;
    usePaywallModalGuard.getState().claim();
    return () => usePaywallModalGuard.getState().release();
  }, [visible]);

  // Real billing currency (MXN for Mexico when configured) — same logic as web's PricingModal.
  const pricing = useBillingPricing();
  const premiumMxn = pricing.currency === "mxn" && pricing.monthly != null && pricing.yearly != null;
  const duoMxn = pricing.currency === "mxn" && pricing.duo_monthly != null && pricing.duo_yearly != null;
  // Apple 3.1.2(c): the amount actually billed today must be the clearest,
  // most prominent price on screen. For yearly billing that's the annual
  // total, not the monthly-equivalent — the equivalent-per-month figure is
  // shown subordinate (smaller, below) purely as a comparison aid.
  const premiumMonthlyEquivalent = premiumMxn
    ? fmtMxn(pricing.yearly! / 12)
    : "$12.08";
  const duoMonthlyEquivalent = duoMxn
    ? fmtMxn(pricing.duo_yearly! / 12)
    : "$18.75";
  const premiumAnnualTotal = premiumMxn ? fmtMxn(pricing.yearly!) : "$144.99";
  const duoAnnualTotal = duoMxn ? fmtMxn(pricing.duo_yearly!) : "$224.99";
  const regularPrice = plan === "monthly"
    ? (premiumMxn ? fmtMxn(pricing.monthly!) : "$14.99")
    : premiumAnnualTotal;
  const duoPrice = plan === "monthly"
    ? (duoMxn ? fmtMxn(pricing.duo_monthly!) : "$23.99")
    : duoAnnualTotal;
  const priceUnit = plan === "monthly" ? t("pricingModal.perMonthShort") : t("pricingModal.perYearShort");

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.overlay}>
        <View style={[s.sheet, { backgroundColor: colors.bg, borderColor: colors.border }]}>

          <View style={s.handleRow}>
            <View style={[s.handle, { backgroundColor: colors.border }]} />
          </View>
          <TouchableOpacity onPress={onClose} style={s.closeBtn} hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}>
            <Ionicons name="close" size={20} color={colors.textMuted} />
          </TouchableOpacity>

          {/* `sheet` below caps height at maxHeight + overflow:"hidden" — without
              style={{ flex: 1 }} here, this ScrollView renders at its full
              content height instead of the sheet's available space, so
              `sheet` just clips the overflow with no way to scroll to it.
              Confirmed 2026-09-15: this is why users couldn't scroll a
              paywall taller than the visible sheet. */}
          <ScrollView style={s.scrollFlex} contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false}>
            <Text style={[s.title, { color: colors.text }]}>{t("paywallModal.premiumBadge")}</Text>

            {reason ? (
              <View style={[s.reasonBox, { backgroundColor: "rgba(0,168,94,0.08)", borderColor: "rgba(0,168,94,0.25)" }]}>
                <Text style={[s.reasonText, { color: colors.textSub }]}>🔒 {reason}</Text>
              </View>
            ) : null}

            {/* Plan toggle */}
            <View style={s.toggleRow}>
              {(["monthly", "yearly"] as const).map((p) => (
                <TouchableOpacity
                  key={p}
                  onPress={() => setPlan(p)}
                  style={[
                    s.toggleBtn,
                    { backgroundColor: plan === p ? colors.accent : "transparent", borderColor: plan === p ? colors.accent : colors.border },
                  ]}
                  activeOpacity={0.8}
                >
                  <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: plan === p ? "#000" : colors.textMuted }}>
                    {p === "monthly" ? t("pricingModal.monthly") : t("pricingModal.yearlyDiscount")}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Premium card */}
            <View style={[s.card, { borderColor: "rgba(0,212,126,0.4)", backgroundColor: "#0a1a10" }]}>
              <View style={s.mostPopular}>
                <Text style={s.mostPopularText}>{t("paywallModal.planYearlyBadge")}</Text>
              </View>
              <Text style={s.cardTitleLight}>{t("pricingModal.premium")}</Text>
              <View style={s.priceRow}>
                <Text style={s.priceLight}>{regularPrice}</Text>
                <Text style={s.priceUnitLight}>{premiumMxn ? "MXN " : ""}{priceUnit}</Text>
              </View>
              {plan === "yearly" ? (
                <>
                  <Text style={s.billedLine}>{t("pricingModal.equivalentPerMonth", { amount: premiumMonthlyEquivalent })}</Text>
                  <Text style={[s.savingsLine, { color: "#00d47e" }]}>{t("pricingModal.premiumSavings")}</Text>
                </>
              ) : <View style={{ marginBottom: 14 }} />}

              <TouchableOpacity
                onPress={() => subscribe(plan)}
                disabled={!!subscribing}
                activeOpacity={0.85}
                style={[s.ctaInfo, { backgroundColor: "#00d47e", flexDirection: "row", justifyContent: "center", gap: 8, opacity: subscribing ? 0.7 : 1 }]}
              >
                {subscribing === plan && <ActivityIndicator size="small" color="#06120D" />}
                <Text style={[s.ctaInfoText, { color: "#06120D" }]}>
                  {subscribing === plan ? t("pricingModal.opening") : t("pricingModal.subscribeNow")}
                </Text>
              </TouchableOpacity>

              {HERO_FEATURES.map((f) => (
                <View key={f} style={s.featRow}>
                  <Ionicons name="checkmark" size={14} color="#00d47e" style={{ marginTop: 1 }} />
                  <Text style={s.featTextLight}>{f}</Text>
                </View>
              ))}
              <Text style={s.moreLine}>{t("paywallModal.moreFeatures")}</Text>
            </View>

            {/* Duo card */}
            <View style={[s.card, { borderColor: "rgba(99,102,241,0.4)", backgroundColor: "#0d1020" }]}>
              <View style={s.duoHeader}>
                <Text style={{ fontSize: 18 }}>👫</Text>
                <Text style={s.cardTitleLight}>{t("pricingModal.duoPlan")}</Text>
                <View style={s.newBadge}>
                  <Text style={s.newBadgeText}>{t("pricingModal.new")}</Text>
                </View>
              </View>
              <View style={s.priceRow}>
                <Text style={s.priceLight}>{duoPrice}</Text>
                <Text style={s.priceUnitLight}>{duoMxn ? `MXN ${priceUnit}` : t("pricingModal.usdPeriod", { period: priceUnit })}</Text>
              </View>
              {plan === "yearly" ? (
                <>
                  <Text style={s.billedLine}>{t("pricingModal.equivalentPerMonth", { amount: duoMonthlyEquivalent })}</Text>
                  <Text style={[s.savingsLine, { color: "#818cf8" }]}>{t("pricingModal.duoSavings")}</Text>
                </>
              ) : (
                <Text style={[s.savingsLine, { color: "rgba(255,255,255,0.4)" }]}>{t("pricingModal.billedMonthly")}</Text>
              )}

              <TouchableOpacity
                onPress={() => subscribeDuo(plan)}
                disabled={!!subscribingDuo}
                activeOpacity={0.85}
                style={[s.ctaInfo, { backgroundColor: "#818cf8", flexDirection: "row", justifyContent: "center", gap: 8, opacity: subscribingDuo ? 0.7 : 1 }]}
              >
                {subscribingDuo === plan && <ActivityIndicator size="small" color="#0B0E22" />}
                <Text style={[s.ctaInfoText, { color: "#0B0E22" }]}>
                  {subscribingDuo === plan ? t("pricingModal.opening") : t("pricingModal.subscribeNow")}
                </Text>
              </TouchableOpacity>

              {DUO_FEATURES.map((f, i) => (
                <View key={i} style={s.featRow}>
                  <Ionicons name="checkmark" size={14} color="#818cf8" style={{ marginTop: 1 }} />
                  <Text style={s.featTextDuo}>{f}</Text>
                </View>
              ))}
            </View>

            {/* Trust row */}
            <View style={s.trustRow}>
              {[t("paywallModal.trust1"), t("paywallModal.trust2"), t("paywallModal.trust3")].map((item) => (
                <View key={item} style={s.trustItem}>
                  <Ionicons name="checkmark" size={10} color="#00d47e" />
                  <Text style={[s.trustText, { color: colors.textDim }]}>{item}</Text>
                </View>
              ))}
            </View>

            {/* 1:1 coaching link */}
            <TouchableOpacity
              style={[s.coachingRow, { backgroundColor: colors.bgRaised }]}
              onPress={() => Linking.openURL("https://calendly.com/diego-arria19/sesion-1-1-con-diego-nuvos-ai")}
              activeOpacity={0.7}
            >
              <Text style={s.coachingEmoji}>📅</Text>
              <Text style={[s.coachingText, { color: colors.textMuted }]}>{t("paywallModal.coachingCta")}</Text>
              <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
            </TouchableOpacity>

            {/* Apple 3.1.2(c): functional links to Privacy Policy + Terms of
                Use (EULA) must be reachable from the subscription purchase
                screen itself, not just elsewhere in the app. */}
            <View style={{ flexDirection: "row", justifyContent: "center", gap: 16, marginTop: 14 }}>
              <TouchableOpacity onPress={() => Linking.openURL("https://nuvosai.com/privacy")}>
                <Text style={{ fontSize: 10, color: colors.textDim, textDecorationLine: "underline" }}>
                  {t("profile.bottom.privacyPolicy")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => Linking.openURL("https://nuvosai.com/terms")}>
                <Text style={{ fontSize: 10, color: colors.textDim, textDecorationLine: "underline" }}>
                  {t("profile.bottom.termsOfUse")}
                </Text>
              </TouchableOpacity>
            </View>

            {isRevenueCatSupported() && (
              <TouchableOpacity onPress={handleRestore} disabled={restoring} style={{ marginTop: 14, alignItems: "center", paddingVertical: 8 }}>
                <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.textSub, textDecorationLine: "underline" }}>
                  {restoring ? t("pricingModal.restoring") : t("pricingModal.restorePurchases")}
                </Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.75)", justifyContent: "flex-end" },
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: 1, maxHeight: "92%", overflow: "hidden" },
  handleRow: { alignItems: "center", paddingTop: 12, paddingBottom: 4 },
  handle: { width: 36, height: 4, borderRadius: 2 },
  closeBtn: { position: "absolute", top: 14, right: 16, padding: 6, zIndex: 10 },
  scrollFlex: { flexShrink: 1 },
  scroll: { paddingHorizontal: 20, paddingBottom: 36 },

  title: { fontSize: 19, fontFamily: "DMSans_800ExtraBold", textAlign: "center", marginBottom: 12 },

  reasonBox: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, marginBottom: 14 },
  reasonText: { fontSize: 12, textAlign: "center" },

  toggleRow: { flexDirection: "row", justifyContent: "center", gap: 8, marginBottom: 16 },
  toggleBtn: { paddingHorizontal: 16, paddingVertical: 6, borderRadius: 20, borderWidth: 1 },

  card: { borderRadius: 20, borderWidth: 1.5, padding: 16, marginBottom: 12, overflow: "hidden", position: "relative" },
  mostPopular: { position: "absolute", top: 0, left: "50%", transform: [{ translateX: -50 }], backgroundColor: "#f59e0b", paddingHorizontal: 10, paddingVertical: 3, borderBottomLeftRadius: 8, borderBottomRightRadius: 8 },
  mostPopularText: { fontSize: 9, fontFamily: "DMSans_800ExtraBold", color: "#000" },
  cardTitleLight: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: "#fff", marginBottom: 2, marginTop: 12 },
  priceRow: { flexDirection: "row", alignItems: "baseline", gap: 6, marginBottom: 2 },
  priceLight: { fontSize: 28, fontFamily: "DMSans_800ExtraBold", color: "#fff" },
  priceUnitLight: { fontSize: 12, color: "rgba(255,255,255,0.5)" },
  billedLine: { fontSize: 11, color: "rgba(255,255,255,0.55)" },
  savingsLine: { fontSize: 10, marginBottom: 14 },

  ctaSolid: { borderRadius: 14, paddingVertical: 12, alignItems: "center", marginBottom: 14 },
  ctaSolidText: { fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: "#000" },
  ctaOutline: { borderRadius: 14, paddingVertical: 12, alignItems: "center", marginBottom: 14, backgroundColor: "rgba(99,102,241,0.2)", borderWidth: 1, borderColor: "rgba(99,102,241,0.4)" },
  ctaOutlineText: { fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: "#818cf8" },
  ctaInfo: { borderRadius: 14, paddingVertical: 12, paddingHorizontal: 10, alignItems: "center", marginBottom: 14, backgroundColor: "rgba(255,255,255,0.06)" },
  ctaInfoText: { fontSize: 12, fontFamily: "DMSans_700Bold", color: "rgba(255,255,255,0.75)", textAlign: "center" },

  featRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 8 },
  featTextLight: { fontSize: 12, color: "rgba(255,255,255,0.8)", flex: 1 },
  featTextDuo: { fontSize: 12, color: "rgba(255,255,255,0.75)", flex: 1 },
  moreLine: { fontSize: 10.5, fontStyle: "italic", color: "rgba(255,255,255,0.45)", marginTop: 2, paddingTop: 8, borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.15)", borderStyle: "dashed" },

  duoHeader: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 },
  newBadge: { backgroundColor: "rgba(99,102,241,0.2)", borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 },
  newBadgeText: { fontSize: 9, fontFamily: "DMSans_800ExtraBold", color: "#818cf8" },

  trustRow: { flexDirection: "row", justifyContent: "center", gap: 14, flexWrap: "wrap", marginBottom: 12 },
  trustItem: { flexDirection: "row", alignItems: "center", gap: 3 },
  trustText: { fontSize: 10 },

  coachingRow: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14 },
  coachingEmoji: { fontSize: 14 },
  coachingText: { flex: 1, fontSize: 12, fontFamily: "DMSans_500Medium" },
});
