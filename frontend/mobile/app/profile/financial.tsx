import React, { useEffect, useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, SafeAreaView, ActivityIndicator, Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { financialProfileApi } from "../../src/lib/api";

function getStyles(t: TFunction): { value: string; label: string; emoji: string }[] {
  return [
    { value: "value",    label: "Value",      emoji: "📖" },
    { value: "growth",   label: "Growth",     emoji: "🚀" },
    { value: "dividend", label: t("profileFinancial.styles.dividend"), emoji: "💰" },
    { value: "index",    label: t("profileFinancial.styles.index"),    emoji: "📊" },
    { value: "momentum", label: "Momentum",   emoji: "⚡" },
  ];
}

function getGoalTypes(t: TFunction): { value: string; label: string }[] {
  return [
    { value: "retirement",     label: t("profileFinancial.goalTypes.retirement") },
    { value: "house",          label: t("profileFinancial.goalTypes.house") },
    { value: "freedom_number", label: t("profileFinancial.goalTypes.freedom_number") },
    { value: "education",      label: t("profileFinancial.goalTypes.education") },
    { value: "emergency_fund", label: t("profileFinancial.goalTypes.emergency_fund") },
    { value: "custom",         label: t("profileFinancial.goalTypes.custom") },
  ];
}

interface Goal {
  id: string;
  goal_type: string;
  label?: string;
  target_usd?: number;
  is_primary: boolean;
}

export default function FinancialProfileScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const STYLES = getStyles(t);
  const GOAL_TYPES = getGoalTypes(t);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [netWorth, setNetWorth] = useState("");
  const [expenses, setExpenses] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [style, setStyle] = useState("not_set");
  const [horizon, setHorizon] = useState("");
  const [freedomTarget, setFreedomTarget] = useState("");
  const [goals, setGoals] = useState<Goal[]>([]);
  const [addingGoal, setAddingGoal] = useState(false);
  const [savingGoal, setSavingGoal] = useState(false);
  const [goalType, setGoalType] = useState("freedom_number");
  const [goalAmount, setGoalAmount] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [profRes, goalsRes] = await Promise.all([
          financialProfileApi.get(),
          financialProfileApi.getGoals(),
        ]);
        const p = profRes.data;
        setNetWorth(p.net_worth_usd != null ? String(p.net_worth_usd) : "");
        setExpenses(p.monthly_expenses_usd != null ? String(p.monthly_expenses_usd) : "");
        setCurrency(p.currency || "USD");
        setStyle(p.investing_style || "not_set");
        setHorizon(p.time_horizon_years != null ? String(p.time_horizon_years) : "");
        setFreedomTarget(p.financial_freedom_target_usd != null ? String(p.financial_freedom_target_usd) : "");
        setGoals(goalsRes.data?.goals || []);
      } catch {
        // leave fields blank — user can still fill and save
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // "120,000" (a very natural way to type net worth) silently became 120
  // via a bare parseFloat (it stops at the comma); any non-numeric garbage
  // became NaN, which JSON.stringify turns into null — silently clearing
  // the field server-side instead of rejecting the input.
  const parseMoney = (s: string): number | null => {
    const n = parseFloat(s.replace(/,/g, ""));
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const handleSave = async () => {
    const netWorthNum = netWorth ? parseMoney(netWorth) : undefined;
    const expensesNum = expenses ? parseMoney(expenses) : undefined;
    const horizonNum = horizon ? parseMoney(horizon) : undefined;
    const freedomTargetNum = freedomTarget ? parseMoney(freedomTarget) : undefined;
    if (
      (netWorth && netWorthNum === null) || (expenses && expensesNum === null) ||
      (horizon && horizonNum === null) || (freedomTarget && freedomTargetNum === null)
    ) {
      Alert.alert(t("profileFinancial.error"), t("profileFinancial.saveFailed"));
      return;
    }
    setSaving(true);
    try {
      const fields: Record<string, unknown> = { currency, investing_style: style };
      if (netWorthNum != null) fields.net_worth_usd = netWorthNum;
      if (expensesNum != null) fields.monthly_expenses_usd = expensesNum;
      if (horizonNum != null) fields.time_horizon_years = Math.round(horizonNum);
      if (freedomTargetNum != null) fields.financial_freedom_target_usd = freedomTargetNum;
      await financialProfileApi.update(fields);
      Alert.alert(t("profileFinancial.saved"), t("profileFinancial.savedBody"));
    } catch (e: any) {
      Alert.alert(t("profileFinancial.error"), e?.response?.data?.detail || t("profileFinancial.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleAddGoal = async () => {
    if (!goalAmount || savingGoal) return;
    const amount = parseMoney(goalAmount);
    if (amount === null) {
      Alert.alert(t("profileFinancial.error"), t("profileFinancial.addGoalFailed"));
      return;
    }
    setSavingGoal(true);
    try {
      const res = await financialProfileApi.addGoal({
        goal_type: goalType,
        target_usd: amount,
        is_primary: goals.length === 0,
      });
      setGoals((g) => [...g, { id: res.data.id, goal_type: goalType, target_usd: amount, is_primary: g.length === 0 }]);
      setGoalAmount("");
      setAddingGoal(false);
    } catch (e: any) {
      Alert.alert(t("profileFinancial.error"), t("profileFinancial.addGoalFailed"));
    } finally {
      setSavingGoal(false);
    }
  };

  const handleDeleteGoal = async (id: string) => {
    try {
      await financialProfileApi.deleteGoal(id);
      setGoals((g) => g.filter((x) => x.id !== id));
    } catch {}
  };

  if (loading) {
    return (
      <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <Text style={[st.section, { color: colors.textDim }]}>{t("profileFinancial.yourFinancialSituation")}</Text>

        <Text style={[st.label, { color: colors.textMuted }]}>{t("profileFinancial.netWorth")}</Text>
        <TextInput
          style={[st.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
          value={netWorth} onChangeText={setNetWorth} keyboardType="numeric"
          placeholder="120000" placeholderTextColor={colors.placeholder}
        />

        <Text style={[st.label, { color: colors.textMuted, marginTop: 16 }]}>{t("profileFinancial.monthlyExpenses")}</Text>
        <TextInput
          style={[st.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
          value={expenses} onChangeText={setExpenses} keyboardType="numeric"
          placeholder="3000" placeholderTextColor={colors.placeholder}
        />

        <Text style={[st.label, { color: colors.textMuted, marginTop: 16 }]}>{t("profileFinancial.currency")}</Text>
        <TextInput
          style={[st.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
          value={currency} onChangeText={(v) => setCurrency(v.toUpperCase().slice(0, 3))}
          placeholder="USD" placeholderTextColor={colors.placeholder} autoCapitalize="characters"
        />

        <Text style={[st.section, { color: colors.textDim, marginTop: 28 }]}>{t("profileFinancial.investingStyle")}</Text>
        <View style={st.chipsRow}>
          {STYLES.map((opt) => (
            <TouchableOpacity
              key={opt.value}
              onPress={() => setStyle(opt.value)}
              style={[
                st.chip,
                { borderColor: style === opt.value ? colors.accent : colors.border, backgroundColor: style === opt.value ? colors.accent + "18" : colors.card },
              ]}
            >
              <Text style={{ fontSize: 14 }}>{opt.emoji}</Text>
              <Text style={[st.chipText, { color: style === opt.value ? colors.accentLight : colors.textMuted }]}>{opt.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={[st.section, { color: colors.textDim, marginTop: 28 }]}>{t("profileFinancial.horizonAndGoal")}</Text>

        <Text style={[st.label, { color: colors.textMuted }]}>{t("profileFinancial.timeHorizon")}</Text>
        <TextInput
          style={[st.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
          value={horizon} onChangeText={setHorizon} keyboardType="numeric"
          placeholder="15" placeholderTextColor={colors.placeholder}
        />

        <Text style={[st.label, { color: colors.textMuted, marginTop: 16 }]}>{t("profileFinancial.freedomTarget")}</Text>
        <TextInput
          style={[st.input, { backgroundColor: colors.card, borderColor: colors.border, color: colors.text }]}
          value={freedomTarget} onChangeText={setFreedomTarget} keyboardType="numeric"
          placeholder="1000000" placeholderTextColor={colors.placeholder}
        />

        <TouchableOpacity
          style={[st.saveBtn, { backgroundColor: colors.accent, opacity: saving ? 0.6 : 1 }]}
          onPress={handleSave}
          disabled={saving}
        >
          <Text style={st.saveBtnText}>{saving ? t("profileEdit.saving") : t("profileEdit.saveChanges")}</Text>
        </TouchableOpacity>

        <View style={st.sectionHeaderRow}>
          <Text style={[st.section, { color: colors.textDim }]}>{t("profileFinancial.yourGoals")}</Text>
          <TouchableOpacity onPress={() => setAddingGoal((v) => !v)}>
            <Ionicons name={addingGoal ? "close" : "add-circle-outline"} size={22} color={colors.accentLight} />
          </TouchableOpacity>
        </View>

        {goals.map((g) => (
          <View key={g.id} style={[st.goalRow, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[st.goalType, { color: colors.text }]}>
                {GOAL_TYPES.find((gt) => gt.value === g.goal_type)?.label || g.goal_type}
              </Text>
              {g.target_usd != null && (
                <Text style={[st.goalAmount, { color: colors.textMuted }]}>${g.target_usd.toLocaleString()}</Text>
              )}
            </View>
            <TouchableOpacity onPress={() => handleDeleteGoal(g.id)}>
              <Ionicons name="trash-outline" size={18} color={colors.textDim} />
            </TouchableOpacity>
          </View>
        ))}

        {addingGoal && (
          <View style={[st.addGoalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={st.chipsRow}>
              {GOAL_TYPES.map((gt) => (
                <TouchableOpacity
                  key={gt.value}
                  onPress={() => setGoalType(gt.value)}
                  style={[
                    st.chip,
                    { borderColor: goalType === gt.value ? colors.accent : colors.border, backgroundColor: goalType === gt.value ? colors.accent + "18" : "transparent" },
                  ]}
                >
                  <Text style={[st.chipText, { color: goalType === gt.value ? colors.accentLight : colors.textMuted }]}>{gt.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={[st.input, { backgroundColor: colors.bg, borderColor: colors.border, color: colors.text, marginTop: 10 }]}
              value={goalAmount} onChangeText={setGoalAmount} keyboardType="numeric"
              placeholder={t("profileFinancial.targetAmountPlaceholder")} placeholderTextColor={colors.placeholder}
            />
            <TouchableOpacity style={[st.saveBtn, { backgroundColor: colors.accent, marginTop: 10, opacity: savingGoal ? 0.6 : 1 }]} onPress={handleAddGoal} disabled={savingGoal}>
              <Text style={st.saveBtnText}>{t("profileFinancial.addGoal")}</Text>
            </TouchableOpacity>
          </View>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20 },
  section: { fontSize: 12, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 12 },
  sectionHeaderRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 28, marginBottom: 12 },
  label: { fontSize: 13, marginBottom: 6, fontFamily: "DMSans_600SemiBold" },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1 },
  chipText: { fontSize: 12, fontFamily: "DMSans_700Bold" },
  saveBtn: { borderRadius: 14, paddingVertical: 14, alignItems: "center", marginTop: 20 },
  saveBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 15 },
  goalRow: { flexDirection: "row", alignItems: "center", borderRadius: 12, borderWidth: 1, padding: 14, marginBottom: 8 },
  goalType: { fontSize: 14, fontFamily: "DMSans_700Bold" },
  goalAmount: { fontSize: 12, marginTop: 2 },
  addGoalCard: { borderRadius: 14, borderWidth: 1, padding: 14, marginTop: 4 },
});
