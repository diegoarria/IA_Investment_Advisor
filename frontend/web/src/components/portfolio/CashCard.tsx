"use client";

import { Pencil, Plus, Wallet, X } from "lucide-react";
import type { TFunction } from "i18next";
import { GlowCard, IconSquare, RADAR_GREEN } from "@/components/subvaluadas/radarUi";
import type { CashHolding } from "@/lib/cashDividendsStore";

// Rediseño premium de "Efectivo disponible para invertir" (Diego,
// 2026-12-18): el saldo total es el elemento visual principal, cada
// instrumento (CETES, banco, bonos...) se lista con su propia tasa
// REAL (nunca inventada — viene de cashDividendsStore/backend), y
// agregar/editar/eliminar son las únicas acciones porque son las
// únicas que ya existen. No hay botón "Transferir": esa funcionalidad
// no existe hoy en la app, y el brief pide no inventar acciones.
// Toda la lógica (estado del formulario, cálculo de cashTotal, la
// conversión de moneda) sigue viviendo en portfolio/page.tsx — este
// componente es puramente de presentación.

interface CashForm {
  amount: string;
  instrument: CashHolding["instrument"];
  label: string;
  rate: string;
}

export default function CashCard({
  t, holdings, total, currencySymbol, portfolioCurrency, convertHolding,
  formOpen, editingId, form, onFormChange, onOpenForm, onCancelForm, onSave, onEdit, onRemove,
}: {
  t: TFunction;
  holdings: CashHolding[];
  total: number;
  currencySymbol: string;
  portfolioCurrency: string;
  convertHolding: (c: CashHolding) => number;
  formOpen: boolean;
  editingId: string | null;
  form: CashForm;
  onFormChange: (updater: (f: CashForm) => CashForm) => void;
  onOpenForm: () => void;
  onCancelForm: () => void;
  onSave: () => void;
  onEdit: (c: CashHolding) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <GlowCard tint={RADAR_GREEN} className="!p-5">
      <div className="flex items-start justify-between gap-3 mb-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <IconSquare color={RADAR_GREEN} size={36}>
            <Wallet className="w-[18px] h-[18px]" style={{ color: RADAR_GREEN }} />
          </IconSquare>
          <div className="min-w-0">
            <p className="text-[15px] font-extrabold tracking-tight truncate" style={{ color: "var(--text)" }}>
              {t("portfolio.cash.title")}
            </p>
            <p className="text-[11.5px] leading-tight" style={{ color: "var(--muted)" }}>
              {t("portfolio.cash.description")}
            </p>
          </div>
        </div>
      </div>

      {/* El saldo total es el protagonista visual de la tarjeta. */}
      <div className="mb-4">
        <p className="text-[10.5px] font-black uppercase tracking-[0.8px] mb-1" style={{ color: "var(--muted)" }}>
          {t("portfolio.cash.totalLabel")}
        </p>
        <p className="text-[32px] font-black leading-none tracking-tight" style={{ color: "var(--text)" }}>
          {currencySymbol}{total.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </p>
      </div>

      {holdings.length > 0 && (
        <div className="space-y-1.5 mb-3">
          {holdings.map((c) => (
            <div
              key={c.id}
              data-testid="cash-holding-row"
              onClick={() => onEdit(c)}
              className="flex items-center justify-between rounded-2xl px-3.5 py-2.5 cursor-pointer transition-opacity hover:opacity-80"
              style={{ background: "var(--raised)", border: "1px solid var(--border)" }}
            >
              <div className="min-w-0">
                <p className="text-[12.5px] font-bold truncate" style={{ color: "var(--text)" }}>
                  {t(`portfolio.cash.instrument.${c.instrument}`)}{c.label ? ` · ${c.label}` : ""}
                </p>
                {c.rate_pct ? (
                  <p className="text-[11px] font-bold mt-0.5" style={{ color: RADAR_GREEN }}>
                    {c.rate_pct.toFixed(2)}{t("portfolio.cash.annualRate")}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <span className="font-extrabold text-[13px]" style={{ color: "var(--text)" }}>
                  {currencySymbol}{convertHolding(c).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
                <Pencil className="w-3.5 h-3.5" style={{ color: "var(--dim)" }} />
                <button
                  onClick={(e) => { e.stopPropagation(); onRemove(c.id); }}
                  aria-label={t("portfolio.cash.remove")}
                  className="rounded-full p-0.5 hover:opacity-70"
                  style={{ color: "var(--dim)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {formOpen ? (
        <div className="space-y-2 rounded-2xl p-3" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
          <div className="flex gap-2">
            <input
              type="number" min="0" step="any"
              placeholder={t("portfolio.cash.amountPlaceholder", { currency: portfolioCurrency })}
              value={form.amount}
              onChange={(e) => onFormChange((f) => ({ ...f, amount: e.target.value }))}
              className="flex-1 rounded-lg border px-2.5 py-1.5 text-sm outline-none"
              style={{ background: "var(--card)", borderColor: "var(--border)", color: "var(--text)" }}
            />
            <select
              value={form.instrument}
              onChange={(e) => onFormChange((f) => ({ ...f, instrument: e.target.value as CashHolding["instrument"] }))}
              className="rounded-lg border px-2 py-1.5 text-sm outline-none"
              style={{ background: "var(--card)", borderColor: "var(--border)", color: "var(--text)" }}
            >
              <option value="cetes">{t("portfolio.cash.instrument.cetes")}</option>
              <option value="bank">{t("portfolio.cash.instrument.bank")}</option>
              <option value="bonds">{t("portfolio.cash.instrument.bonds")}</option>
              <option value="other">{t("portfolio.cash.instrument.other")}</option>
            </select>
          </div>
          <input
            type="text"
            placeholder={t("portfolio.cash.notePlaceholder")}
            value={form.label}
            onChange={(e) => onFormChange((f) => ({ ...f, label: e.target.value }))}
            className="w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none"
            style={{ background: "var(--card)", borderColor: "var(--border)", color: "var(--text)" }}
          />
          <div>
            <input
              type="number" min="0" step="any"
              placeholder={t("portfolio.cash.ratePlaceholder")}
              value={form.rate}
              onChange={(e) => onFormChange((f) => ({ ...f, rate: e.target.value }))}
              className="w-full rounded-lg border px-2.5 py-1.5 text-sm outline-none"
              style={{ background: "var(--card)", borderColor: "var(--border)", color: "var(--text)" }}
            />
            <p className="text-[10px] mt-1" style={{ color: "var(--dim)" }}>
              {form.instrument === "cetes" || form.instrument === "bonds"
                ? t("portfolio.cash.rateHintAuto")
                : t("portfolio.cash.rateHintManual")}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={onCancelForm}
              className="flex-1 py-2 rounded-lg border text-xs font-semibold"
              style={{ borderColor: "var(--border)", color: "var(--muted)" }}
            >
              {t("portfolio.cash.cancel")}
            </button>
            <button
              onClick={onSave}
              disabled={!form.amount}
              className="flex-[2] py-2 rounded-lg text-xs font-bold text-white disabled:opacity-40"
              style={{ background: RADAR_GREEN }}
            >
              {editingId ? t("portfolio.cash.saveChanges") : t("portfolio.cash.save")}
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={onOpenForm}
          className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-[13px] font-bold transition-opacity hover:opacity-85"
          style={{ background: `${RADAR_GREEN}1f`, color: RADAR_GREEN, border: `1px solid ${RADAR_GREEN}4d` }}
        >
          <Plus className="w-4 h-4" />
          {t("portfolio.cash.addCash")}
        </button>
      )}
    </GlowCard>
  );
}
