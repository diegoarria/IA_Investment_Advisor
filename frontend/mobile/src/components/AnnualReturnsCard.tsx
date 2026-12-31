import React, { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, TextInput, StyleSheet, ActivityIndicator, Modal } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useTheme } from "../lib/ThemeContext";
import { annualReturnsApi, type AnnualReturnRow, type AnnualReturnStats, type AnnualReturnBenchmarkInfo } from "../lib/api";
import { GlowCard } from "./subvaluadas/companyDiagnosticShared";

// Perfil — "Mis rendimientos anuales" (paridad Web, components/profile/
// AnnualReturnsCard.tsx, Diego 2026-12-15): mismos endpoints de
// annualReturnsApi (backend/app/api/routes/annual_returns.py), así que
// lo que el usuario registra aquí aparece igual en Web y viceversa. El
// backend calcula TODAS las stats (CAGR, promedio simple, mejor/peor
// año); este componente solo presenta la respuesta.
//
// El año en curso (row.source === "live") nunca se carga a mano: lo
// calcula el backend del rendimiento real YTD del portafolio (el mismo
// número que Portafolio y Wrapped ya muestran). Tocarlo abre una nota
// explicativa, nunca el formulario de edición.

const GREEN = "#22c55e";
const RED = "#ef4444";

function fmtPct(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

function pctColor(n: number | null | undefined, muted: string): string {
  if (n === null || n === undefined) return muted;
  return n >= 0 ? GREEN : RED;
}

function Tile({ tint, border, children }: { tint: string; border: string; children: React.ReactNode }) {
  return (
    <View style={[st.tile, { borderColor: border, backgroundColor: `${tint}0d` }]}>
      {children}
    </View>
  );
}

export default function AnnualReturnsCard() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const accent = colors.accent;

  const [rows, setRows] = useState<AnnualReturnRow[]>([]);
  const [stats, setStats] = useState<AnnualReturnStats | null>(null);
  const [benchmark, setBenchmark] = useState<AnnualReturnBenchmarkInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingYear, setEditingYear] = useState<number | null>(null);
  const [yearInput, setYearInput] = useState("");
  const [returnInput, setReturnInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteYear, setConfirmDeleteYear] = useState<number | null>(null);
  const [liveInfoOpen, setLiveInfoOpen] = useState(false);

  const loadedRef = useRef(false);
  const currentYear = new Date().getFullYear();
  const liveRow = rows.find((r) => r.source === "live") ?? null;

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    annualReturnsApi.list()
      .then((res) => {
        setRows(res.data?.returns ?? []);
        setStats(res.data?.stats ?? null);
        setBenchmark(res.data?.benchmark ?? null);
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, []);

  function openAddModal() {
    setEditingYear(null);
    setYearInput(String(liveRow ? currentYear - 1 : currentYear));
    setReturnInput("");
    setNoteInput("");
    setFormError("");
    setModalOpen(true);
  }

  function openEditModal(row: AnnualReturnRow) {
    if (row.source === "live") {
      setLiveInfoOpen(true);
      return;
    }
    setEditingYear(row.year);
    setYearInput(String(row.year));
    setReturnInput(String(row.return_pct));
    setNoteInput(row.note ?? "");
    setFormError("");
    setConfirmDeleteYear(null);
    setModalOpen(true);
  }

  async function handleSave() {
    setFormError("");
    const year = parseInt(yearInput, 10);
    const returnPct = parseFloat(returnInput);

    if (!Number.isFinite(year) || year < 1950 || year > currentYear) {
      setFormError(t("profile.annualReturns.invalidYear", { maxYear: currentYear }));
      return;
    }
    if (!Number.isFinite(returnPct)) {
      setFormError(t("profile.annualReturns.invalidReturn"));
      return;
    }
    if (year === currentYear && liveRow) {
      setFormError(t("profile.annualReturns.liveYearBlocked"));
      return;
    }
    if (editingYear === null && rows.some((r) => r.year === year) && !formError) {
      // Same-year collision on add: the backend upserts fine, but surface
      // the warning as the error line rather than a native confirm — the
      // user just taps Save again to proceed.
      setFormError(t("profile.annualReturns.yearInUse"));
    }

    setSaving(true);
    try {
      const res = await annualReturnsApi.save(year, returnPct, noteInput.trim() || null);
      setRows(res.data?.returns ?? []);
      setStats(res.data?.stats ?? null);
      setBenchmark(res.data?.benchmark ?? null);
      setModalOpen(false);
    } catch {
      setFormError(t("profile.annualReturns.saveError"));
    }
    setSaving(false);
  }

  async function handleDelete(year: number) {
    setDeleting(true);
    try {
      const res = await annualReturnsApi.remove(year);
      setRows(res.data?.returns ?? []);
      setStats(res.data?.stats ?? null);
      setBenchmark(res.data?.benchmark ?? null);
      setModalOpen(false);
      setConfirmDeleteYear(null);
    } catch {
      setFormError(t("profile.annualReturns.saveError"));
    }
    setDeleting(false);
  }

  const hasData = rows.length > 0;
  const cagr = stats?.geometric_average_pct ?? null;
  const cagrAvailable = stats !== null && stats.count > 0 && cagr !== null;

  return (
    <View>
      <View style={st.header}>
        <Text style={[st.title, { color: colors.text }]}>{t("profile.annualReturns.title")}</Text>
        <TouchableOpacity
          onPress={openAddModal}
          style={[st.addBtn, { backgroundColor: accent }]}
          activeOpacity={0.85}
        >
          <Ionicons name="add" size={14} color="#06120D" />
          <Text style={st.addBtnText}>{t("profile.annualReturns.addYear")}</Text>
        </TouchableOpacity>
      </View>

      <GlowCard colors={colors} tint={accent}>
        {loading ? (
          <View style={st.center}>
            <ActivityIndicator color={accent} />
          </View>
        ) : loadError ? (
          <Text style={[st.errorText, { color: RED }]}>{t("profile.annualReturns.loadError")}</Text>
        ) : !hasData ? (
          <View style={st.emptyWrap}>
            <View style={[st.emptyIcon, { backgroundColor: `${accent}1a` }]}>
              <Ionicons name="trending-up-outline" size={26} color={accent} />
            </View>
            <Text style={[st.emptyBody, { color: colors.textMuted }]}>{t("profile.annualReturns.subtitle")}</Text>
            <Text style={[st.emptyBody, { color: colors.textDim, fontSize: 11 }]}>{t("profile.annualReturns.empty")}</Text>
            <TouchableOpacity onPress={openAddModal} style={[st.emptyAddBtn, { backgroundColor: accent }]} activeOpacity={0.85}>
              <Ionicons name="add" size={16} color="#06120D" />
              <Text style={st.emptyAddBtnText}>{t("profile.annualReturns.addYear")}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View>
            {/* Hero: CAGR */}
            <View style={st.heroWrap}>
              <Text style={[st.heroLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.annualizedAvg")}</Text>
              <View style={st.heroRow}>
                {cagrAvailable && (
                  <Ionicons name={cagr! >= 0 ? "trending-up" : "trending-down"} size={22} color={cagr! >= 0 ? GREEN : RED} />
                )}
                <Text style={[st.heroValue, { color: cagrAvailable ? pctColor(cagr, colors.textMuted) : colors.textMuted }]}>
                  {cagrAvailable ? fmtPct(cagr) : "—"}
                </Text>
              </View>
              <Text style={[st.heroSub, { color: colors.textMuted }]}>
                {t("profile.annualReturns.simpleAvg")}: <Text style={{ fontWeight: "700", color: pctColor(stats?.simple_average_pct, colors.textMuted) }}>{fmtPct(stats?.simple_average_pct)}</Text>
              </Text>
            </View>

            <View style={[st.noteBox, { backgroundColor: colors.cardElevated }]}>
              <Ionicons name="information-circle-outline" size={14} color={colors.textDim} style={{ marginTop: 1 }} />
              <Text style={[st.noteText, { color: colors.textMuted }]}>{t("profile.annualReturns.geometricNote")}</Text>
            </View>

            {benchmark && (benchmark.stats.geometric_average_pct !== null || benchmark.stats.simple_average_pct !== null) && (
              <Tile tint={accent} border={colors.border}>
                <Text style={[st.benchTitle, { color: colors.textDim }]}>
                  {t("profile.annualReturns.vsBenchmarkTitle", { label: benchmark.label })}
                </Text>
                <View style={st.benchRow}>
                  <View style={st.benchCol}>
                    <Text style={[st.benchColLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.you")}</Text>
                    <Text style={[st.benchColValue, { color: cagrAvailable ? pctColor(cagr, colors.textMuted) : colors.textMuted }]}>
                      {cagrAvailable ? fmtPct(cagr) : "—"}
                    </Text>
                  </View>
                  <View style={st.benchCol}>
                    <Text style={[st.benchColLabel, { color: colors.textMuted }]} numberOfLines={1}>{benchmark.label}</Text>
                    <Text style={[st.benchColValue, { color: pctColor(benchmark.stats.geometric_average_pct, colors.textMuted) }]}>
                      {fmtPct(benchmark.stats.geometric_average_pct)}
                    </Text>
                  </View>
                </View>
                {cagrAvailable && benchmark.stats.geometric_average_pct !== null && (() => {
                  const alpha = cagr! - benchmark.stats.geometric_average_pct!;
                  return (
                    <Text style={[st.benchAlpha, { borderTopColor: colors.border, color: alpha >= 0 ? GREEN : RED }]}>
                      {alpha >= 0
                        ? t("profile.annualReturns.beatingBenchmark", { pts: alpha.toFixed(2), label: benchmark.label })
                        : t("profile.annualReturns.laggingBenchmark", { pts: Math.abs(alpha).toFixed(2), label: benchmark.label })}
                    </Text>
                  );
                })()}
              </Tile>
            )}

            {/* Stat grid */}
            <View style={st.grid}>
              <Tile tint={accent} border={colors.border}>
                <Text style={[st.tileLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.yearsTracked")}</Text>
                <Text style={[st.tileValue, { color: colors.text }]}>{stats?.count ?? 0}</Text>
                {!!stats?.first_year && !!stats?.last_year && (
                  <Text style={[st.tileSub, { color: colors.textDim }]}>{stats.first_year}–{stats.last_year}</Text>
                )}
              </Tile>
              <Tile tint={accent} border={colors.border}>
                <Text style={[st.tileLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.totalGrowth")}</Text>
                <Text style={[st.tileValue, { color: pctColor(stats?.total_compounded_growth_pct, colors.textMuted) }]}>
                  {fmtPct(stats?.total_compounded_growth_pct, 1)}
                </Text>
              </Tile>
              <Tile tint={GREEN} border={colors.border}>
                <Text style={[st.tileLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.bestYear")}</Text>
                {stats?.best_year ? (
                  <Text style={[st.tileValueSm, { color: GREEN }]}>
                    {fmtPct(stats.best_year.return_pct)} <Text style={{ fontSize: 11, fontWeight: "600", color: colors.textMuted }}>· {stats.best_year.year}</Text>
                  </Text>
                ) : <Text style={{ color: colors.textMuted, fontSize: 13 }}>—</Text>}
              </Tile>
              <Tile tint={RED} border={colors.border}>
                <Text style={[st.tileLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.worstYear")}</Text>
                {stats?.worst_year ? (
                  <Text style={[st.tileValueSm, { color: RED }]}>
                    {fmtPct(stats.worst_year.return_pct)} <Text style={{ fontSize: 11, fontWeight: "600", color: colors.textMuted }}>· {stats.worst_year.year}</Text>
                  </Text>
                ) : <Text style={{ color: colors.textMuted, fontSize: 13 }}>—</Text>}
              </Tile>
            </View>

            {/* Year-by-year list */}
            <Text style={[st.editHint, { color: colors.textDim }]}>{t("profile.annualReturns.editHint")}</Text>
            <View style={[st.listWrap, { borderColor: colors.border }]}>
              {[...rows].sort((a, b) => b.year - a.year).map((row, i) => (
                <TouchableOpacity
                  key={row.year}
                  onPress={() => openEditModal(row)}
                  activeOpacity={0.75}
                  style={[
                    st.listRow,
                    { backgroundColor: colors.card },
                    i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                  ]}
                >
                  <View style={[st.yearBadge, { backgroundColor: `${pctColor(row.return_pct, colors.textMuted)}18` }]}>
                    <Text style={[st.yearBadgeText, { color: pctColor(row.return_pct, colors.textMuted) }]}>{row.year}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text style={[st.rowReturn, { color: pctColor(row.return_pct, colors.textMuted) }]}>{fmtPct(row.return_pct)}</Text>
                      {row.source === "live" && (
                        <View style={[st.liveBadge, { backgroundColor: `${accent}1f` }]}>
                          <Ionicons name="radio" size={9} color={accent} />
                          <Text style={[st.liveBadgeText, { color: accent }]}>{t("profile.annualReturns.liveBadge")}</Text>
                        </View>
                      )}
                    </View>
                    {!!row.note && <Text style={[st.rowNote, { color: colors.textMuted }]} numberOfLines={1}>{row.note}</Text>}
                  </View>
                  {row.benchmark_return_pct !== null && row.benchmark_return_pct !== undefined && (
                    <View style={{ alignItems: "flex-end" }}>
                      <Text style={[st.rowBenchLabel, { color: colors.textDim }]}>{t("profile.annualReturns.sp500Short")}</Text>
                      <Text style={[st.rowBenchValue, { color: pctColor(row.benchmark_return_pct, colors.textMuted) }]}>
                        {fmtPct(row.benchmark_return_pct, 1)}
                      </Text>
                    </View>
                  )}
                  <Ionicons name={row.source === "live" ? "information-circle-outline" : "pencil-outline"} size={15} color={colors.textDim} />
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}
      </GlowCard>

      {/* Add/Edit modal */}
      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={() => { if (!saving && !deleting) setModalOpen(false); }}>
        <View style={st.modalOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => !saving && !deleting && setModalOpen(false)} />
          <View style={[st.modalCard, { backgroundColor: colors.card }]}>
            <View style={st.modalHeader}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
                <View style={[st.modalIcon, { backgroundColor: `${accent}1a` }]}>
                  <Ionicons name="trending-up-outline" size={16} color={accent} />
                </View>
                <Text style={[st.modalTitle, { color: colors.text }]} numberOfLines={1}>
                  {editingYear === null ? t("profile.annualReturns.modalTitleAdd") : t("profile.annualReturns.modalTitleEdit", { year: editingYear })}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setModalOpen(false)} hitSlop={10}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={st.field}>
              <Text style={[st.fieldLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.yearLabel")}</Text>
              <TextInput
                value={yearInput}
                editable={editingYear === null}
                onChangeText={setYearInput}
                keyboardType="number-pad"
                style={[st.input, { backgroundColor: colors.cardElevated, borderColor: colors.border, color: colors.text, opacity: editingYear === null ? 1 : 0.6 }]}
              />
            </View>

            <View style={st.field}>
              <Text style={[st.fieldLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.returnLabel")}</Text>
              <TextInput
                value={returnInput}
                onChangeText={setReturnInput}
                keyboardType="numbers-and-punctuation"
                placeholder={t("profile.annualReturns.returnPlaceholder")}
                placeholderTextColor={colors.textDim}
                autoFocus
                style={[st.input, { backgroundColor: colors.cardElevated, borderColor: colors.border, color: colors.text }]}
              />
            </View>

            <View style={st.field}>
              <Text style={[st.fieldLabel, { color: colors.textMuted }]}>{t("profile.annualReturns.noteLabel")}</Text>
              <TextInput
                value={noteInput}
                onChangeText={(v) => setNoteInput(v.slice(0, 280))}
                placeholder={t("profile.annualReturns.notePlaceholder")}
                placeholderTextColor={colors.textDim}
                style={[st.input, { backgroundColor: colors.cardElevated, borderColor: colors.border, color: colors.text }]}
              />
            </View>

            {!!formError && <Text style={[st.formError, { color: RED }]}>{formError}</Text>}

            <View style={st.modalActions}>
              {editingYear !== null && (
                confirmDeleteYear === editingYear ? (
                  <TouchableOpacity
                    disabled={deleting}
                    onPress={() => handleDelete(editingYear)}
                    style={[st.btn, st.deleteConfirmBtn, { backgroundColor: RED, opacity: deleting ? 0.6 : 1 }]}
                  >
                    <Text style={st.btnTextWhite}>{deleting ? t("common.saving") : t("profile.annualReturns.confirmDelete", { year: editingYear })}</Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    disabled={saving || deleting}
                    onPress={() => setConfirmDeleteYear(editingYear)}
                    style={[st.btn, st.deleteBtn, { borderColor: "rgba(239,68,68,0.35)", opacity: saving || deleting ? 0.6 : 1 }]}
                  >
                    <Ionicons name="trash-outline" size={16} color={RED} />
                  </TouchableOpacity>
                )
              )}
              {!(editingYear !== null && confirmDeleteYear === editingYear) && (
                <>
                  <TouchableOpacity
                    disabled={saving || deleting}
                    onPress={() => setModalOpen(false)}
                    style={[st.btn, st.cancelBtn, { backgroundColor: colors.cardElevated, borderColor: colors.border, opacity: saving || deleting ? 0.6 : 1 }]}
                  >
                    <Text style={[st.btnText, { color: colors.textMuted }]}>{t("profile.annualReturns.cancel")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={saving || deleting}
                    onPress={handleSave}
                    style={[st.btn, st.saveBtn, { backgroundColor: accent, opacity: saving || deleting ? 0.6 : 1 }]}
                  >
                    {saving ? <ActivityIndicator color="#06120D" /> : <Text style={st.btnTextWhite}>{t("profile.annualReturns.save")}</Text>}
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* Live current-year info */}
      <Modal visible={liveInfoOpen && !!liveRow} transparent animationType="fade" onRequestClose={() => setLiveInfoOpen(false)}>
        <View style={st.modalOverlay}>
          <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => setLiveInfoOpen(false)} />
          <View style={[st.modalCard, { backgroundColor: colors.card, alignItems: "center" }]}>
            <View style={[st.modalIcon, { width: 48, height: 48, borderRadius: 16, backgroundColor: `${accent}1a` }]}>
              <Ionicons name="radio" size={22} color={accent} />
            </View>
            {liveRow && (
              <Text style={[st.liveInfoValue, { color: colors.text }]}>
                {fmtPct(liveRow.return_pct)} <Text style={{ fontWeight: "600", color: colors.textMuted }}>· {liveRow.year}</Text>
              </Text>
            )}
            <Text style={[st.liveInfoBody, { color: colors.textMuted }]}>{t("profile.annualReturns.liveInfoBody")}</Text>
            <TouchableOpacity onPress={() => setLiveInfoOpen(false)} style={[st.btn, st.saveBtn, { backgroundColor: accent, width: "100%" }]}>
              <Text style={st.btnTextWhite}>{t("profile.annualReturns.liveInfoClose")}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10, gap: 8 },
  title: { fontSize: 17, fontFamily: "DMSans_800ExtraBold" },
  addBtn: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999 },
  addBtnText: { fontSize: 11, fontFamily: "DMSans_700Bold", color: "#06120D" },
  center: { alignItems: "center", justifyContent: "center", paddingVertical: 28 },
  errorText: { textAlign: "center", paddingVertical: 14, fontSize: 12 },
  emptyWrap: { alignItems: "center", gap: 10, paddingVertical: 16 },
  emptyIcon: { width: 54, height: 54, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  emptyBody: { fontSize: 13, textAlign: "center", maxWidth: 270, lineHeight: 18 },
  emptyAddBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, paddingVertical: 11, borderRadius: 14, marginTop: 2 },
  emptyAddBtnText: { fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: "#06120D" },
  heroWrap: { alignItems: "center", paddingVertical: 4 },
  heroLabel: { fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 6 },
  heroRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  heroValue: { fontSize: 36, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.5 },
  heroSub: { fontSize: 12, marginTop: 8 },
  noteBox: { flexDirection: "row", gap: 8, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 14 },
  noteText: { flex: 1, fontSize: 11, lineHeight: 15 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 14 },
  tile: { borderWidth: 1, borderRadius: 16, padding: 12, width: "47.5%" },
  tileLabel: { fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 4 },
  tileValue: { fontSize: 18, fontFamily: "DMSans_800ExtraBold" },
  tileValueSm: { fontSize: 14, fontFamily: "DMSans_800ExtraBold" },
  tileSub: { fontSize: 10, marginTop: 2 },
  benchTitle: { fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, textAlign: "center", marginBottom: 10 },
  benchRow: { flexDirection: "row" },
  benchCol: { flex: 1, alignItems: "center" },
  benchColLabel: { fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", marginBottom: 4 },
  benchColValue: { fontSize: 19, fontFamily: "DMSans_800ExtraBold" },
  benchAlpha: { textAlign: "center", fontSize: 12, fontFamily: "DMSans_700Bold", marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  editHint: { fontSize: 10, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, marginTop: 16, marginBottom: 6 },
  listWrap: { borderWidth: 1, borderRadius: 16, overflow: "hidden" },
  listRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  yearBadge: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  yearBadgeText: { fontSize: 11, fontFamily: "DMSans_800ExtraBold" },
  rowReturn: { fontSize: 14, fontFamily: "DMSans_700Bold" },
  rowNote: { fontSize: 11, marginTop: 1 },
  liveBadge: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999 },
  liveBadgeText: { fontSize: 9, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase" },
  rowBenchLabel: { fontSize: 9, fontFamily: "DMSans_700Bold", textTransform: "uppercase" },
  rowBenchValue: { fontSize: 12, fontFamily: "DMSans_700Bold" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  modalCard: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, paddingBottom: 32, gap: 14 },
  modalHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  modalIcon: { width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  modalTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", flexShrink: 1 },
  field: { gap: 6 },
  fieldLabel: { fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14, fontFamily: "DMSans_700Bold" },
  formError: { fontSize: 12 },
  modalActions: { flexDirection: "row", gap: 8, marginTop: 2 },
  btn: { flex: 1, paddingVertical: 13, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  btnText: { fontSize: 13, fontFamily: "DMSans_700Bold" },
  btnTextWhite: { fontSize: 13, fontFamily: "DMSans_700Bold", color: "#06120D" },
  cancelBtn: { borderWidth: 1 },
  saveBtn: {},
  deleteBtn: { flex: 0, width: 48, borderWidth: 1 },
  deleteConfirmBtn: {},
  liveInfoValue: { fontSize: 16, fontFamily: "DMSans_800ExtraBold" },
  liveInfoBody: { fontSize: 13, textAlign: "center", lineHeight: 18 },
});
