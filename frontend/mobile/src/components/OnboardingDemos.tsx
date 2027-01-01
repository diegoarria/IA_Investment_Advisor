import React, { useEffect, useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { TFunction } from "i18next";
import StockAvatar from "./StockAvatar";

// 8-step onboarding redesign (2027-01), step 05 ("Un vistazo rápido a
// Nuvos"). Mirror of frontend/web/src/components/marketing/EcosystemDemo.tsx
// — mobile has no public marketing site to already have these, so they're
// built fresh here, same posture: real-feeling UI, fixed example data,
// clearly labeled as illustrative (onboarding8.demo.*.note), never a live
// backend call this early in the funnel.

const GREEN = "#00d47e";
const CARD = "#111318";
const BORDER = "#1a1d27";
const TEXT = "#fff";
const SUB = "#9ca3af";
const MUTED = "#4b5563";

// ─── Arthur: types his answer ───────────────────────────────────────────────

export function ArthurDemoRN({ t }: { t: TFunction }) {
  const reply = t("onboarding8.demo.arthurReply");
  const [n, setN] = useState(0);
  const [run, setRun] = useState(0);
  useEffect(() => {
    setN(0);
    const id = setInterval(() => setN((v) => (v >= reply.length ? v : v + 3)), 22);
    return () => clearInterval(id);
  }, [reply, run]);
  const done = n >= reply.length;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ alignItems: "flex-end" }}>
        <View style={{ maxWidth: "85%", backgroundColor: GREEN, borderRadius: 16, borderBottomRightRadius: 4, paddingHorizontal: 14, paddingVertical: 9 }}>
          <Text style={{ color: "#03130b", fontSize: 13, fontFamily: "DMSans_700Bold" }}>{t("onboarding8.demo.arthurQuestion")}</Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
        <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: "rgba(167,139,250,0.16)", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="sparkles" size={14} color="#a78bfa" />
        </View>
        <View style={{ flex: 1, backgroundColor: CARD, borderWidth: 1, borderColor: BORDER, borderRadius: 16, borderTopLeftRadius: 4, paddingHorizontal: 14, paddingVertical: 11, minHeight: 90 }}>
          <Text style={{ color: TEXT, fontSize: 13, lineHeight: 19 }}>{reply.slice(0, n)}</Text>
        </View>
      </View>
      {done && (
        <TouchableOpacity onPress={() => setRun((r) => r + 1)} style={{ flexDirection: "row", alignSelf: "center", alignItems: "center", gap: 5 }}>
          <Ionicons name="refresh" size={12} color={GREEN} />
          <Text style={{ color: GREEN, fontSize: 11, fontFamily: "DMSans_700Bold" }}>{t("common.replay", { defaultValue: "Repetir" })}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// ─── Empresa: fair value, three scenarios ───────────────────────────────────

export function FairValueDemoRN({ t }: { t: TFunction }) {
  const PRICE = 100;
  const scenarios = [
    { key: "conservative", value: 84, color: "#f59e0b" },
    { key: "base", value: 108, color: GREEN },
    { key: "optimistic", value: 131, color: "#60a5fa" },
  ] as const;
  const [i, setI] = useState(1);
  const s = scenarios[i];
  const diff = Math.round(((s.value - PRICE) / PRICE) * 100);
  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {scenarios.map((sc, idx) => (
          <TouchableOpacity key={sc.key} onPress={() => setI(idx)}
                             style={{ flex: 1, paddingVertical: 9, borderRadius: 12, alignItems: "center", backgroundColor: idx === i ? sc.color + "26" : CARD, borderWidth: 1, borderColor: idx === i ? sc.color : BORDER }}>
            <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: idx === i ? sc.color : SUB }}>{t(`onboarding8.demo.fairValue.${sc.key}`)}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <View style={{ borderRadius: 14, paddingVertical: 14, alignItems: "center", backgroundColor: s.color + "14", borderWidth: 1, borderColor: s.color + "44" }}>
        <Text style={{ fontSize: 24, fontFamily: "DMSans_800ExtraBold", color: s.color }}>{diff >= 0 ? "+" : ""}{diff}%</Text>
        <Text style={{ fontSize: 11, color: SUB, marginTop: 2 }}>{t("onboarding8.demo.fairValue.vsPrice")}</Text>
      </View>
      <Text style={{ fontSize: 11, color: MUTED, textAlign: "center" }}>{t("onboarding8.demo.fairValue.note")}</Text>
    </View>
  );
}

// ─── Portafolio: Portfolio X-Ray — concentration ────────────────────────────

export function PortfolioXRayDemoRN({ t }: { t: TFunction }) {
  const rows = [
    { ticker: "AAPL", pct: 34, color: GREEN },
    { ticker: "MSFT", pct: 22, color: "#60a5fa" },
    { ticker: "NVDA", pct: 18, color: "#a78bfa" },
    { ticker: "GOOGL", pct: 14, color: "#f59e0b" },
    { ticker: t("onboardingQuick.other", { defaultValue: "Otros" }), pct: 12, color: BORDER },
  ];
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: TEXT, fontSize: 12, fontFamily: "DMSans_700Bold" }}>{t("onboarding8.demo.xray.title")}</Text>
      <View style={{ flexDirection: "row", height: 10, borderRadius: 6, overflow: "hidden", backgroundColor: BORDER }}>
        {rows.map((r) => <View key={r.ticker} style={{ width: `${r.pct}%`, backgroundColor: r.color }} />)}
      </View>
      <View style={{ gap: 7 }}>
        {rows.map((r) => (
          <View key={r.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: r.color }} />
            <Text style={{ flex: 1, fontSize: 12, fontFamily: "DMSans_600SemiBold", color: TEXT }}>{r.ticker}</Text>
            <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: SUB }}>{r.pct}%</Text>
          </View>
        ))}
      </View>
      <View style={{ borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: "rgba(245,158,11,0.08)", borderWidth: 1, borderColor: "rgba(245,158,11,0.25)" }}>
        <Text style={{ fontSize: 12, lineHeight: 17, color: "#f59e0b" }}>{t("onboarding8.demo.xray.insight")}</Text>
      </View>
      <Text style={{ fontSize: 11, color: MUTED, textAlign: "center" }}>{t("onboarding8.demo.xray.note")}</Text>
    </View>
  );
}

// ─── ETF: look-through holdings ─────────────────────────────────────────────

export function EtfLookThroughDemoRN({ t }: { t: TFunction }) {
  const holdings = [
    { ticker: "AAPL", pct: 7.1 },
    { ticker: "MSFT", pct: 6.4 },
    { ticker: "NVDA", pct: 5.8 },
    { ticker: "AMZN", pct: 3.9 },
  ];
  return (
    <View style={{ gap: 12 }}>
      <View style={{ borderRadius: 12, paddingVertical: 10, alignItems: "center", backgroundColor: CARD, borderWidth: 1, borderColor: BORDER }}>
        <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", letterSpacing: 0.5, textTransform: "uppercase", color: MUTED }}>{t("onboarding8.demo.etf.fundLabel")}</Text>
        <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: TEXT, marginTop: 2 }}>SPY · S&P 500</Text>
      </View>
      <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", letterSpacing: 0.5, textTransform: "uppercase", color: MUTED }}>{t("onboarding8.demo.etf.topHoldings")}</Text>
      <View style={{ gap: 9 }}>
        {holdings.map((h) => (
          <View key={h.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <StockAvatar ticker={h.ticker} size={26} />
            <Text style={{ flex: 1, fontSize: 13, fontFamily: "DMSans_600SemiBold", color: TEXT }}>{h.ticker}</Text>
            <View style={{ width: 70, height: 5, borderRadius: 3, backgroundColor: BORDER, overflow: "hidden" }}>
              <View style={{ height: "100%", borderRadius: 3, width: `${(h.pct / 7.1) * 100}%`, backgroundColor: GREEN }} />
            </View>
            <Text style={{ width: 36, textAlign: "right", fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: SUB }}>{h.pct}%</Text>
          </View>
        ))}
      </View>
      <View style={{ borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: "rgba(96,165,250,0.08)", borderWidth: 1, borderColor: "rgba(96,165,250,0.25)" }}>
        <Text style={{ fontSize: 12, lineHeight: 17, color: "#60a5fa" }}>{t("onboarding8.demo.etf.insight")}</Text>
      </View>
      <Text style={{ fontSize: 11, color: MUTED, textAlign: "center" }}>{t("onboarding8.demo.etf.note")}</Text>
    </View>
  );
}

// ─── Academy: a bite-sized lesson ───────────────────────────────────────────

export function AcademyDemoRN({ t }: { t: TFunction }) {
  const lessons = [
    { done: true, label: t("onboarding8.demo.academy.lesson1") },
    { done: true, label: t("onboarding8.demo.academy.lesson2") },
    { done: false, label: t("onboarding8.demo.academy.lesson3") },
  ];
  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: TEXT, fontSize: 12, fontFamily: "DMSans_700Bold" }}>{t("onboarding8.demo.academy.title")}</Text>
      <View style={{ gap: 8 }}>
        {lessons.map((l, i) => (
          <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 11, backgroundColor: CARD, borderWidth: 1, borderColor: BORDER }}>
            <Ionicons name="checkmark-circle" size={16} color={l.done ? GREEN : BORDER} />
            <Text style={{ flex: 1, fontSize: 13, fontFamily: "DMSans_600SemiBold", color: l.done ? TEXT : MUTED }}>{l.label}</Text>
          </View>
        ))}
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: BORDER, overflow: "hidden" }}>
        <View style={{ height: "100%", width: "66%", borderRadius: 3, backgroundColor: GREEN }} />
      </View>
      <Text style={{ fontSize: 11, color: MUTED, textAlign: "center" }}>{t("onboarding8.demo.academy.note")}</Text>
    </View>
  );
}
