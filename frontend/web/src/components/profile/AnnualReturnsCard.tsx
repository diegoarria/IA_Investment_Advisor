"use client";

// Perfil — "Mis rendimientos anuales" (Diego, 2026-12-15): el usuario
// registra el rendimiento (%) de cada año que ha invertido, incluyendo
// años pasados (p.ej. 2012..hoy si empezó entonces), y la app calcula su
// rendimiento anual promedio sobre ese período — tanto el promedio
// simple como el CAGR (promedio geométrico compuesto), que es el número
// honesto de "cuánto realmente rindió tu dinero cada año".
//
// Backend: backend/app/api/routes/annual_returns.py +
// app/services/annual_returns_service.py (migration 131, applied
// 2026-12-15). Todo el cálculo de stats (CAGR, promedio simple, mejor/
// peor año, crecimiento acumulado) viene del backend — este componente
// solo presenta la respuesta, nunca recalcula.
//
// El año EN CURSO (row.source === "live") nunca se carga a mano: el
// backend lo calcula del rendimiento real YTD del portafolio del
// usuario (el mismo número que /portfolio y Wrapped ya muestran) y se
// recalcula en cada carga de esta tarjeta, así que se va moviendo solo
// conforme pasa el año. Tocarlo abre una nota explicativa, nunca el
// formulario de edición — el backend también rechaza (400) cualquier
// intento de guardarlo/borrarlo a mano mientras ese valor en vivo exista.
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { Plus, TrendingUp, TrendingDown, X, Trash2, Loader2, LineChart, Info, Pencil, Radio } from "lucide-react";
import { annualReturnsApi } from "@/lib/api";
import { GlowCard, RaisedTile, IconSquare } from "@/components/subvaluadas/radarUi";

interface AnnualReturnRow {
  year: number;
  return_pct: number;
  note: string | null;
  updated_at: string | null;
  source?: "live" | "manual";
  benchmark_return_pct?: number | null;
}

interface AnnualReturnStats {
  count: number;
  first_year: number | null;
  last_year: number | null;
  years_span: number;
  simple_average_pct: number | null;
  geometric_average_pct: number | null;
  best_year: { year: number; return_pct: number } | null;
  worst_year: { year: number; return_pct: number } | null;
  total_compounded_growth_pct: number | null;
  positive_years: number;
  negative_years: number;
}

interface BenchmarkInfo {
  ticker: string;
  label: string;
  stats: AnnualReturnStats;
}

const ACCENT = "var(--accent)";
const GREEN = "#22c55e";
const RED = "#ef4444";

function fmtPct(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

function pctColor(n: number | null | undefined): string {
  if (n === null || n === undefined) return "var(--muted)";
  return n >= 0 ? GREEN : RED;
}

export default function AnnualReturnsCard({ t }: { t: TFunction }) {
  const [rows, setRows] = useState<AnnualReturnRow[]>([]);
  const [stats, setStats] = useState<AnnualReturnStats | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkInfo | null>(null);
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
    // The current year is auto-managed once a live YTD value exists —
    // default the picker to the most recent year that's actually free
    // to add manually, instead of pointing straight at one the backend
    // will reject.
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
    // Editing an existing year keeps its own slot; adding a new one that
    // collides with an already-tracked year still saves fine (the backend
    // upserts by year), but confirm so it never looks like a silent
    // duplicate was created.
    if (editingYear === null && rows.some((r) => r.year === year)) {
      const proceed = window.confirm(t("profile.annualReturns.yearInUse"));
      if (!proceed) return;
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
    <div>
      <div className="flex items-center justify-between mb-3 gap-2">
        <p className="text-[18px] font-extrabold tracking-tight" style={{ color: "var(--text)" }}>
          {t("profile.annualReturns.title")}
        </p>
        <button
          onClick={openAddModal}
          className="shrink-0 flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-full transition-opacity hover:opacity-85"
          style={{ background: ACCENT, color: "#06120D" }}
        >
          <Plus className="w-3.5 h-3.5" />
          {t("profile.annualReturns.addYear")}
        </button>
      </div>

      <GlowCard tint={ACCENT}>
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8">
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: ACCENT }} />
            <span className="text-xs" style={{ color: "var(--muted)" }}>{t("profile.loadingEllipsis")}</span>
          </div>
        ) : loadError ? (
          <p className="text-xs text-center py-4" style={{ color: RED }}>{t("profile.annualReturns.loadError")}</p>
        ) : !hasData ? (
          <div className="flex flex-col items-center text-center gap-3 py-6">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: `${ACCENT}1a` }}>
              <LineChart className="w-7 h-7" style={{ color: ACCENT }} />
            </div>
            <p className="text-sm leading-relaxed max-w-[280px]" style={{ color: "var(--muted)" }}>
              {t("profile.annualReturns.subtitle")}
            </p>
            <p className="text-xs max-w-[260px]" style={{ color: "var(--dim)" }}>{t("profile.annualReturns.empty")}</p>
            <button
              onClick={openAddModal}
              className="mt-1 flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-extrabold transition-opacity hover:opacity-90"
              style={{ background: ACCENT, color: "#06120D" }}
            >
              <Plus className="w-4 h-4" />
              {t("profile.annualReturns.addYear")}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Hero: CAGR */}
            <div className="text-center py-1.5">
              <p className="text-[11px] font-bold uppercase tracking-wider mb-1.5" style={{ color: "var(--muted)" }}>
                {t("profile.annualReturns.annualizedAvg")}
              </p>
              <div className="flex items-center justify-center gap-2">
                {cagrAvailable && (cagr! >= 0
                  ? <TrendingUp className="w-6 h-6" style={{ color: GREEN }} />
                  : <TrendingDown className="w-6 h-6" style={{ color: RED }} />)}
                <span className="text-[40px] font-black leading-none tracking-tight" style={{ color: cagrAvailable ? pctColor(cagr) : "var(--muted)" }}>
                  {cagrAvailable ? fmtPct(cagr) : "—"}
                </span>
              </div>
              <p className="text-xs mt-2" style={{ color: "var(--muted)" }}>
                {t("profile.annualReturns.simpleAvg")}: <span className="font-bold" style={{ color: pctColor(stats?.simple_average_pct) }}>{fmtPct(stats?.simple_average_pct)}</span>
              </p>
            </div>

            <div className="flex items-start gap-2 rounded-xl px-3 py-2.5" style={{ background: "var(--raised)" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: "var(--dim)" }} />
              <p className="text-[11px] leading-relaxed" style={{ color: "var(--muted)" }}>{t("profile.annualReturns.geometricNote")}</p>
            </div>

            {/* vs S&P 500 — same period, same CAGR math, reusing SPY's own
                dividend-adjusted series (see get_benchmark_returns) so this
                comparison can never disagree with the buy-and-hold
                simulation elsewhere in the app that uses the same ticker. */}
            {benchmark && (benchmark.stats.geometric_average_pct !== null || benchmark.stats.simple_average_pct !== null) && (
              <RaisedTile tint={ACCENT}>
                <p className="text-[10px] font-bold uppercase tracking-wide mb-3 text-center" style={{ color: "var(--dim)" }}>
                  {t("profile.annualReturns.vsBenchmarkTitle", { label: benchmark.label })}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div className="text-center">
                    <p className="text-[10px] font-semibold uppercase mb-1" style={{ color: "var(--muted)" }}>{t("profile.annualReturns.you")}</p>
                    <p className="text-xl font-black" style={{ color: cagrAvailable ? pctColor(cagr) : "var(--muted)" }}>
                      {cagrAvailable ? fmtPct(cagr) : "—"}
                    </p>
                  </div>
                  <div className="text-center">
                    <p className="text-[10px] font-semibold uppercase mb-1 truncate" style={{ color: "var(--muted)" }}>{benchmark.label}</p>
                    <p className="text-xl font-black" style={{ color: pctColor(benchmark.stats.geometric_average_pct) }}>
                      {fmtPct(benchmark.stats.geometric_average_pct)}
                    </p>
                  </div>
                </div>
                {cagrAvailable && benchmark.stats.geometric_average_pct !== null && (() => {
                  const alpha = cagr! - benchmark.stats.geometric_average_pct!;
                  return (
                    <p className="text-center text-xs mt-3 pt-3 font-bold border-t" style={{ borderColor: "var(--border)", color: alpha >= 0 ? GREEN : RED }}>
                      {alpha >= 0
                        ? t("profile.annualReturns.beatingBenchmark", { pts: alpha.toFixed(2), label: benchmark.label })
                        : t("profile.annualReturns.laggingBenchmark", { pts: Math.abs(alpha).toFixed(2), label: benchmark.label })}
                    </p>
                  );
                })()}
              </RaisedTile>
            )}

            {/* Stat grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <RaisedTile tint={ACCENT}>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("profile.annualReturns.yearsTracked")}
                </p>
                <p className="text-lg font-black" style={{ color: "var(--text)" }}>{stats?.count ?? 0}</p>
                {stats?.first_year && stats?.last_year && (
                  <p className="text-[10px] mt-0.5" style={{ color: "var(--dim)" }}>{stats.first_year}–{stats.last_year}</p>
                )}
              </RaisedTile>
              <RaisedTile tint={ACCENT}>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("profile.annualReturns.totalGrowth")}
                </p>
                <p className="text-lg font-black" style={{ color: pctColor(stats?.total_compounded_growth_pct) }}>
                  {fmtPct(stats?.total_compounded_growth_pct, 1)}
                </p>
              </RaisedTile>
              <RaisedTile tint={GREEN}>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("profile.annualReturns.bestYear")}
                </p>
                {stats?.best_year ? (
                  <p className="text-sm font-black" style={{ color: GREEN }}>
                    {fmtPct(stats.best_year.return_pct)} <span className="font-semibold text-[11px]" style={{ color: "var(--muted)" }}>· {stats.best_year.year}</span>
                  </p>
                ) : <p className="text-sm" style={{ color: "var(--muted)" }}>—</p>}
              </RaisedTile>
              <RaisedTile tint={RED}>
                <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                  {t("profile.annualReturns.worstYear")}
                </p>
                {stats?.worst_year ? (
                  <p className="text-sm font-black" style={{ color: RED }}>
                    {fmtPct(stats.worst_year.return_pct)} <span className="font-semibold text-[11px]" style={{ color: "var(--muted)" }}>· {stats.worst_year.year}</span>
                  </p>
                ) : <p className="text-sm" style={{ color: "var(--muted)" }}>—</p>}
              </RaisedTile>
            </div>

            {/* Year-by-year list */}
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--dim)" }}>
                {t("profile.annualReturns.editHint")}
              </p>
              <div className="rounded-2xl border overflow-hidden" style={{ borderColor: "var(--border)" }}>
                {[...rows].sort((a, b) => b.year - a.year).map((row, i) => (
                  <button
                    key={row.year}
                    onClick={() => openEditModal(row)}
                    className={`w-full flex items-center gap-3 px-3.5 py-3 text-left hover:opacity-80 transition-opacity${i > 0 ? " border-t" : ""}`}
                    style={{ borderColor: "var(--border)", background: "var(--card)" }}
                  >
                    <div
                      className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0 text-xs font-black"
                      style={{ background: `${pctColor(row.return_pct)}18`, color: pctColor(row.return_pct) }}
                    >
                      {row.year}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm font-bold" style={{ color: pctColor(row.return_pct) }}>{fmtPct(row.return_pct)}</p>
                        {row.source === "live" && (
                          <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-full"
                                style={{ background: `${ACCENT}1f`, color: ACCENT }}>
                            <Radio className="w-2.5 h-2.5 animate-pulse" />
                            {t("profile.annualReturns.liveBadge")}
                          </span>
                        )}
                      </div>
                      {row.note && <p className="text-[11px] truncate" style={{ color: "var(--muted)" }}>{row.note}</p>}
                    </div>
                    {row.benchmark_return_pct !== null && row.benchmark_return_pct !== undefined && (
                      <div className="text-right shrink-0">
                        <p className="text-[9px] font-semibold uppercase tracking-wide" style={{ color: "var(--dim)" }}>
                          {t("profile.annualReturns.sp500Short")}
                        </p>
                        <p className="text-xs font-bold" style={{ color: pctColor(row.benchmark_return_pct) }}>
                          {fmtPct(row.benchmark_return_pct, 1)}
                        </p>
                      </div>
                    )}
                    {row.source === "live"
                      ? <Info className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--dim)" }} />
                      : <Pencil className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--dim)" }} />}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </GlowCard>

      {/* Add/Edit modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
          style={{ background: "rgba(0,0,0,0.6)" }}
          onClick={() => !saving && !deleting && setModalOpen(false)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 pb-8 space-y-4"
            style={{ background: "var(--card)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <IconSquare color={ACCENT} size={34}><LineChart className="w-4 h-4" style={{ color: ACCENT }} /></IconSquare>
                <p className="font-extrabold text-base" style={{ color: "var(--text)" }}>
                  {editingYear === null ? t("profile.annualReturns.modalTitleAdd") : t("profile.annualReturns.modalTitleEdit", { year: editingYear })}
                </p>
              </div>
              <button onClick={() => setModalOpen(false)} className="p-1 rounded-full hover:opacity-70">
                <X className="w-5 h-5" style={{ color: "var(--muted)" }} />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                {t("profile.annualReturns.yearLabel")}
              </label>
              <input
                type="number"
                inputMode="numeric"
                value={yearInput}
                disabled={editingYear !== null}
                onChange={(e) => setYearInput(e.target.value)}
                min={1950}
                max={currentYear}
                className="w-full px-3.5 py-3 rounded-xl text-sm font-semibold outline-none disabled:opacity-60"
                style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                {t("profile.annualReturns.returnLabel")}
              </label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                value={returnInput}
                onChange={(e) => setReturnInput(e.target.value)}
                placeholder={t("profile.annualReturns.returnPlaceholder")}
                autoFocus
                className="w-full px-3.5 py-3 rounded-xl text-sm font-semibold outline-none"
                style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                {t("profile.annualReturns.noteLabel")}
              </label>
              <input
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value.slice(0, 280))}
                placeholder={t("profile.annualReturns.notePlaceholder")}
                className="w-full px-3.5 py-3 rounded-xl text-sm outline-none"
                style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
              />
            </div>

            {formError && <p className="text-xs" style={{ color: RED }}>{formError}</p>}

            <div className="flex gap-2 pt-1">
              {editingYear !== null && (
                confirmDeleteYear === editingYear ? (
                  <button
                    disabled={deleting}
                    onClick={() => handleDelete(editingYear)}
                    className="flex-1 py-3 rounded-xl text-sm font-bold text-white disabled:opacity-60"
                    style={{ background: RED }}
                  >
                    {deleting ? t("common.saving") : t("profile.annualReturns.confirmDelete", { year: editingYear })}
                  </button>
                ) : (
                  <button
                    disabled={saving || deleting}
                    onClick={() => setConfirmDeleteYear(editingYear)}
                    className="shrink-0 w-12 flex items-center justify-center rounded-xl border disabled:opacity-60"
                    style={{ borderColor: "rgba(239,68,68,0.35)", color: RED }}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )
              )}
              <button
                disabled={saving || deleting || (editingYear !== null && confirmDeleteYear === editingYear)}
                onClick={() => setModalOpen(false)}
                className="flex-1 py-3 rounded-xl text-sm font-bold disabled:opacity-60"
                style={{ background: "var(--raised)", color: "var(--muted)", border: "1px solid var(--border)" }}
              >
                {t("profile.annualReturns.cancel")}
              </button>
              <button
                disabled={saving || deleting || (editingYear !== null && confirmDeleteYear === editingYear)}
                onClick={handleSave}
                className="flex-1 py-3 rounded-xl text-sm font-bold text-white disabled:opacity-60"
                style={{ background: ACCENT, color: "#06120D" }}
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : t("profile.annualReturns.save")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live current-year info — explains why this row has no edit/delete,
          never a form (its value isn't user-entered, see
          get_live_ytd_return's docstring). */}
      {liveInfoOpen && liveRow && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center"
          style={{ background: "rgba(0,0,0,0.6)" }}
          onClick={() => setLiveInfoOpen(false)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl p-6 pb-8 space-y-3 text-center"
            style={{ background: "var(--card)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 mx-auto rounded-2xl flex items-center justify-center" style={{ background: `${ACCENT}1a` }}>
              <Radio className="w-6 h-6 animate-pulse" style={{ color: ACCENT }} />
            </div>
            <p className="font-extrabold text-base" style={{ color: "var(--text)" }}>
              {fmtPct(liveRow.return_pct)} <span className="font-semibold" style={{ color: "var(--muted)" }}>· {liveRow.year}</span>
            </p>
            <p className="text-sm leading-relaxed" style={{ color: "var(--muted)" }}>
              {t("profile.annualReturns.liveInfoBody")}
            </p>
            <button
              onClick={() => setLiveInfoOpen(false)}
              className="w-full py-3 rounded-xl text-sm font-bold text-white"
              style={{ background: ACCENT, color: "#06120D" }}
            >
              {t("profile.annualReturns.liveInfoClose")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
