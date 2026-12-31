import React, { useEffect, useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView, SafeAreaView, ActivityIndicator,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { researchEngineApi, type ThesisVsReality } from "../../src/lib/api";

// Fase 3C (Financial Intelligence Graph) — per-ticker thesis detail,
// split out of the old journal.tsx's inline ThesisRow. Adds two things
// that never existed on mobile: version history (reuses the existing
// GET .../thesis/history, item 3 of Fase 3C's scope) and "Ver Tesis vs.
// Reality" (reuses the exact Fase 3A backend endpoint + response shape
// Web's journal page already consumes — item 4/5 of scope). No new
// thesis system, no new financial logic, no fabricated "status" field —
// see docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md and FASE3A.md.

interface MyThesisRow {
  ticker: string;
  version: number;
  thesis_summary: string;
  strengths: { text: string }[];
  critical_variables: { text: string }[];
  key_risks: { text: string }[];
  invalidation_events: { text: string }[];
  created_at: string;
}

interface ReviewResult {
  what_changed: string | null;
  thesis_change_explanation: string | null;
  new_thesis_version: { version: number } | null;
}

function claimsToLines(claims: { text: string }[] | undefined): string {
  return (claims ?? []).map((c) => c.text).join("\n");
}
function linesToList(value: string): string[] {
  return value.split("\n").map((l) => l.trim()).filter(Boolean);
}
function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

// Fase 3B/3C — renders the three bands the backend returns, always
// separately. The one rule that governs every line of this component: a
// valuation delta is always phrased as "the estimated fair value changed
// from $A to $B because [assumption] changed" — never as a return, a
// gain, or a buy/sell signal. See docs/
// NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md §4 before editing.
function ThesisVsRealityPanel({ data, locale, colors }: { data: ThesisVsReality; locale: string; colors: any }) {
  const { t } = useTranslation();
  const q = data.quantitative;
  const r = data.risks;
  const ql = data.qualitative;

  const claimList = (label: string, claims?: { text: string }[]) =>
    !!claims?.length && (
      <View style={{ marginTop: 8 }}>
        <Text style={{ fontSize: 9.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>{label}</Text>
        {claims.map((c, i) => (
          <Text key={i} style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 2 }}>· {c.text}</Text>
        ))}
      </View>
    );

  return (
    <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, gap: 14 }}>
      {/* Banda cuantitativa */}
      <View>
        <Text style={{ fontSize: 9.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>
          {t("investmentJournal.theses.vsReality.quantitativeTitle")}
        </Text>
        {!q.available ? (
          <Text style={{ fontSize: 12, fontStyle: "italic", color: colors.textMuted, marginTop: 4 }}>
            {t(`investmentJournal.theses.vsReality.${q.reason === "no_current_valuation" ? "noCurrentValuation" : "noHistoricalValuation"}`)}
          </Text>
        ) : (
          <View style={{ marginTop: 6, gap: 6 }}>
            {q.model_version_matches === false && (
              <Text style={{ fontSize: 11, color: "#f59e0b" }}>{t("investmentJournal.theses.vsReality.modelMismatch")}</Text>
            )}
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
              <Text style={{ fontSize: 11, color: colors.textMuted, flexShrink: 1 }}>
                {t("investmentJournal.theses.vsReality.quantitativeThen", { date: formatDate(q.historical!.computed_at || data.thesis_created_at, locale) })}
              </Text>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                {q.historical!.intrinsic_value_usd != null ? `$${q.historical!.intrinsic_value_usd.toFixed(2)}` : "—"}
              </Text>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
              <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("investmentJournal.theses.vsReality.quantitativeNow")}</Text>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.accentLight }}>
                {q.current!.intrinsic_value_usd != null ? `$${q.current!.intrinsic_value_usd.toFixed(2)}` : "—"}
              </Text>
            </View>
          </View>
        )}
      </View>

      {/* Banda de riesgos */}
      <View>
        <Text style={{ fontSize: 9.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>
          {t("investmentJournal.theses.vsReality.riskBandTitle")}
        </Text>
        {!r.available ? (
          <Text style={{ fontSize: 12, fontStyle: "italic", color: colors.textMuted, marginTop: 4 }}>
            {t(`investmentJournal.theses.vsReality.${r.reason === "no_historical_published_content" ? "noHistoricalPublishedContent" : "noPublishedContent"}`)}
          </Text>
        ) : !r.added?.length && !r.removed?.length ? (
          <Text style={{ fontSize: 12, fontStyle: "italic", color: colors.textMuted, marginTop: 4 }}>{t("investmentJournal.theses.vsReality.riskNoChange")}</Text>
        ) : (
          <View style={{ marginTop: 4, gap: 8 }}>
            {!!r.added?.length && (
              <View>
                <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: "#f59e0b" }}>{t("investmentJournal.theses.vsReality.riskAdded")}</Text>
                {r.added.map((risk, i) => (
                  <Text key={i} style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 2 }}>· {risk.explanation}</Text>
                ))}
              </View>
            )}
            {!!r.removed?.length && (
              <View>
                <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("investmentJournal.theses.vsReality.riskRemoved")}</Text>
                {r.removed.map((risk, i) => (
                  <Text key={i} style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 2 }}>· {risk.explanation}</Text>
                ))}
              </View>
            )}
          </View>
        )}
      </View>

      {/* Banda cualitativa (reutiliza el motor existente de Thesis Tracker) */}
      <View>
        <Text style={{ fontSize: 9.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>
          {t("investmentJournal.theses.vsReality.qualitativeTitle")}
        </Text>
        {!ql.available ? (
          <Text style={{ fontSize: 12, fontStyle: "italic", color: colors.textMuted, marginTop: 4 }}>{t("investmentJournal.theses.vsReality.qualitativeNoSignal")}</Text>
        ) : (
          <View style={{ marginTop: 4 }}>
            {ql.what_changed && <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub }}>{ql.what_changed}</Text>}
            {ql.thesis_change_explanation && (
              <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 4 }}>{ql.thesis_change_explanation}</Text>
            )}
            {claimList(t("investmentJournal.theses.vsReality.confirmedVariables"), ql.confirmed_variables)}
            {claimList(t("investmentJournal.theses.vsReality.brokenVariables"), ql.broken_variables)}
            {claimList(t("investmentJournal.theses.vsReality.stillValidRisks"), ql.still_valid_risks)}
            {claimList(t("investmentJournal.theses.vsReality.invalidatedRisks"), ql.invalidated_risks)}
            {claimList(t("investmentJournal.theses.vsReality.newRisksFound"), ql.new_risks)}
          </View>
        )}
      </View>
    </View>
  );
}

export default function JournalThesisDetailScreen() {
  const { ticker: tickerParam } = useLocalSearchParams<{ ticker: string }>();
  const ticker = (tickerParam ?? "").toUpperCase();
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [thesis, setThesis] = useState<MyThesisRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState("");
  const [strengths, setStrengths] = useState("");
  const [risks, setRisks] = useState("");
  const [criticalVars, setCriticalVars] = useState("");
  const [invalidation, setInvalidation] = useState("");
  const [saving, setSaving] = useState(false);

  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState<ReviewResult | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [history, setHistory] = useState<MyThesisRow[] | null>(null);

  const [vsRealityOpen, setVsRealityOpen] = useState(false);
  const [vsRealityLoading, setVsRealityLoading] = useState(false);
  const [vsRealityData, setVsRealityData] = useState<ThesisVsReality | null>(null);
  const [vsRealityError, setVsRealityError] = useState<string | null>(null);

  const applyThesis = (row: MyThesisRow) => {
    setThesis(row);
    setSummary(row.thesis_summary);
    setStrengths(claimsToLines(row.strengths));
    setRisks(claimsToLines(row.key_risks));
    setCriticalVars(claimsToLines(row.critical_variables));
    setInvalidation(claimsToLines(row.invalidation_events));
  };

  useEffect(() => {
    if (!ticker) return;
    let cancelled = false;
    researchEngineApi.getMyThesis(ticker)
      .then((res: any) => { if (!cancelled) applyThesis(res.data); })
      .catch(() => { if (!cancelled) setNotFound(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ticker]);

  const handleSave = async () => {
    if (!summary.trim()) return;
    setSaving(true);
    try {
      const res: any = await researchEngineApi.saveMyThesis(ticker, {
        thesis_summary: summary.trim(),
        strengths: linesToList(strengths),
        critical_variables: linesToList(criticalVars),
        key_risks: linesToList(risks),
        invalidation_events: linesToList(invalidation),
      });
      applyThesis(res.data);
      setEditing(false);
      setHistory(null);
    } catch {
      // real failure — stay in edit mode so the user can retry
    } finally {
      setSaving(false);
    }
  };

  const handleReview = async () => {
    setReviewing(true);
    setReviewError(null);
    try {
      const res: any = await researchEngineApi.reviewThesis(ticker);
      setReview(res.data);
      if (res.data?.new_thesis_version) {
        const refreshed: any = await researchEngineApi.getMyThesis(ticker);
        applyThesis(refreshed.data);
        setHistory(null);
      }
    } catch {
      setReviewError(t("investmentJournal.theses.reviewError"));
    } finally {
      setReviewing(false);
    }
  };

  const handleToggleHistory = async () => {
    if (historyOpen) { setHistoryOpen(false); return; }
    setHistoryOpen(true);
    if (history) return;
    setHistoryLoading(true);
    try {
      const res: any = await researchEngineApi.getThesisHistory(ticker);
      setHistory(res.data?.versions ?? []);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleToggleVsReality = async () => {
    if (vsRealityOpen) { setVsRealityOpen(false); return; }
    setVsRealityOpen(true);
    if (vsRealityData) return;
    setVsRealityLoading(true);
    setVsRealityError(null);
    try {
      const res: any = await researchEngineApi.getThesisVsReality(ticker, i18n.language);
      setVsRealityData(res.data);
    } catch {
      setVsRealityError(t("investmentJournal.theses.vsReality.error"));
    } finally {
      setVsRealityLoading(false);
    }
  };

  const inputStyle = {
    borderWidth: 1, borderColor: colors.border, borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 8, fontSize: 12.5, color: colors.text,
    minHeight: 44, textAlignVertical: "top" as const,
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 14 }}>
        <TouchableOpacity onPress={() => router.back()}><Ionicons name="chevron-back" size={22} color={colors.text} /></TouchableOpacity>
        <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{ticker}</Text>
      </View>

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="small" color={colors.textMuted} />
        </View>
      ) : notFound || !thesis ? (
        <View style={{ padding: 16 }}>
          <Text style={{ fontSize: 12.5, color: colors.textMuted }}>{t("investmentJournal.theses.empty")}</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 0 }}>
          <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <TouchableOpacity onPress={() => router.push(`/subvaluadas?ticker=${ticker}` as any)}>
                  <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("investmentJournal.theses.accessDetail")}</Text>
                </TouchableOpacity>
                <Text style={{ fontSize: 10, color: colors.textMuted, marginTop: 3 }}>
                  {t("investmentJournal.theses.version", { version: thesis.version })}
                  {"  ·  "}
                  {t("investmentJournal.theses.lastUpdated", { date: formatDate(thesis.created_at, i18n.language) })}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 12, shrink: 0 } as any}>
                <TouchableOpacity onPress={() => setEditing((v) => !v)}>
                  <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>
                    {editing ? t("investmentJournal.theses.cancel") : t("investmentJournal.theses.edit")}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handleReview} disabled={reviewing}>
                  <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.accentLight, opacity: reviewing ? 0.4 : 1 }}>
                    {reviewing ? t("investmentJournal.theses.reviewing") : t("investmentJournal.theses.review")}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {editing ? (
              <View style={{ gap: 8 }}>
                <TextInput value={summary} onChangeText={setSummary} multiline numberOfLines={2} placeholder={t("investmentJournal.theses.summaryPlaceholder")} placeholderTextColor={colors.placeholder ?? colors.textMuted} style={inputStyle} />
                <TextInput value={risks} onChangeText={setRisks} multiline numberOfLines={2} placeholder={t("investmentJournal.theses.risksPlaceholder")} placeholderTextColor={colors.placeholder ?? colors.textMuted} style={inputStyle} />
                <TextInput value={strengths} onChangeText={setStrengths} multiline numberOfLines={2} placeholder={t("investmentJournal.theses.strengthsPlaceholder")} placeholderTextColor={colors.placeholder ?? colors.textMuted} style={inputStyle} />
                <TextInput value={criticalVars} onChangeText={setCriticalVars} multiline numberOfLines={2} placeholder={t("investmentJournal.theses.criticalVarsPlaceholder")} placeholderTextColor={colors.placeholder ?? colors.textMuted} style={inputStyle} />
                <TextInput value={invalidation} onChangeText={setInvalidation} multiline numberOfLines={2} placeholder={t("investmentJournal.theses.invalidationPlaceholder")} placeholderTextColor={colors.placeholder ?? colors.textMuted} style={inputStyle} />
                <TouchableOpacity
                  onPress={handleSave}
                  disabled={saving || !summary.trim()}
                  style={{ alignSelf: "flex-start", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9, backgroundColor: colors.accentLight, opacity: saving || !summary.trim() ? 0.4 : 1 }}
                >
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: "#0a0a0a" }}>
                    {saving ? t("investmentJournal.theses.saving") : t("investmentJournal.theses.save")}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>{thesis.thesis_summary}</Text>
            )}

            {reviewError && <Text style={{ fontSize: 11, marginTop: 8, color: colors.down }}>{reviewError}</Text>}
            {review && (
              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, gap: 5 }}>
                <Text style={{ fontSize: 9.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", color: colors.textMuted }}>
                  {t("investmentJournal.theses.reviewResultTitle")}
                </Text>
                {review.what_changed ? (
                  <>
                    <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>{review.what_changed}</Text>
                    {review.thesis_change_explanation && (
                      <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>{review.thesis_change_explanation}</Text>
                    )}
                    {review.new_thesis_version && (
                      <Text style={{ fontSize: 11, color: colors.accentLight }}>
                        {t("investmentJournal.theses.newVersionCreated", { version: review.new_thesis_version.version })}
                      </Text>
                    )}
                  </>
                ) : (
                  <Text style={{ fontSize: 12.5, fontStyle: "italic", color: colors.textMuted }}>{t("investmentJournal.theses.noChange")}</Text>
                )}
              </View>
            )}

            {/* Historial de versiones */}
            <TouchableOpacity onPress={handleToggleHistory} style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>
                {historyOpen ? t("investmentJournal.theses.hideHistory") : t("investmentJournal.theses.versionHistory")}
              </Text>
            </TouchableOpacity>
            {historyOpen && (
              historyLoading ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 }}>
                  <ActivityIndicator size="small" color={colors.textMuted} />
                  <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("investmentJournal.theses.loadingHistory")}</Text>
                </View>
              ) : !history || history.length <= 1 ? (
                <Text style={{ fontSize: 11.5, fontStyle: "italic", color: colors.textMuted, marginTop: 6 }}>{t("investmentJournal.theses.noHistory")}</Text>
              ) : (
                <View style={{ marginTop: 6, gap: 8 }}>
                  {history.map((v) => (
                    <View key={v.version} style={{ borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 8 }}>
                      <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.textMuted }}>
                        {t("investmentJournal.theses.version", { version: v.version })} · {formatDate(v.created_at, i18n.language)}
                      </Text>
                      <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 2 }}>{v.thesis_summary}</Text>
                    </View>
                  ))}
                </View>
              )
            )}

            {/* Ver Tesis vs. Reality */}
            <TouchableOpacity onPress={handleToggleVsReality} style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>
                {vsRealityOpen ? t("investmentJournal.theses.vsReality.hide") : t("investmentJournal.theses.vsReality.toggle")}
              </Text>
            </TouchableOpacity>
            {vsRealityOpen && (
              vsRealityLoading ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 }}>
                  <ActivityIndicator size="small" color={colors.textMuted} />
                  <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("investmentJournal.theses.vsReality.loading")}</Text>
                </View>
              ) : vsRealityError ? (
                <Text style={{ fontSize: 11, color: colors.down, marginTop: 6 }}>{vsRealityError}</Text>
              ) : vsRealityData ? (
                <ThesisVsRealityPanel data={vsRealityData} locale={i18n.language} colors={colors} />
              ) : null
            )}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
