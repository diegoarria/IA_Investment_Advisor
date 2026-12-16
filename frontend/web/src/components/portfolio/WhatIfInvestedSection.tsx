"use client";

// Nuvos Plus — Fase 9: "¿Qué habría pasado si hubieras invertido?",
// dentro de "Antes de invertir" (nunca un tab/app separado — mismo
// criterio que BeforeAfterSimulator.tsx ya sigue). Usa el ticker y el
// monto YA elegidos por el usuario arriba (`ticker`/`amount` props) —
// nunca pide seleccionarlos de nuevo.
//
// Estrictamente una capa de presentación sobre POST /api/portfolio-
// exposure/buy-and-hold-simulation — cada capital inicial, valor final,
// ganancia/pérdida, % acumulado, CAGR, punto de la curva, volatilidad y
// drawdown mostrado aquí se lee verbatim de esa respuesta. Nada aquí
// recalcula un retorno o una tasa anualizada (misma disciplina que
// HistoryPerspective, dentro de BeforeAfterSimulator.tsx).
//
// A diferencia de la pestaña "Historia" (que compara dos composiciones
// DEL PORTAFOLIO), esta sección es una compra única e hipotética de UN
// SOLO activo, sin relación con el portafolio real del usuario — las dos
// vistas nunca muestran el mismo número.
import { useEffect, useRef, useState } from "react";
import { Loader2, AlertTriangle, Info, TrendingUp, TrendingDown } from "lucide-react";
import type { TFunction } from "i18next";
import { GlowCard, IconSquare, RaisedTile } from "@/components/subvaluadas/radarUi";
import { ExpandableSection } from "@/components/ui/ExpandableSection";
import { portfolioExposureApi } from "@/lib/api";
import { buildDisplaySeries, type HistoryPoint } from "@/lib/historyChartDownsample";
import { BuyAndHoldChart } from "@/components/portfolio/BuyAndHoldChart";

const GOLD = "#00e887";

export type WhatIfPeriod = "ytd" | "1y" | "3y" | "5y";
const PERIODS: WhatIfPeriod[] = ["ytd", "1y", "3y", "5y"];
type WhatIfTab = WhatIfPeriod | "real";

interface PeriodAvailable {
  available: true;
  period: WhatIfPeriod;
  window_status: "full" | "partial";
  start_date: string;
  end_date: string;
  observations: number;
  final_value: number;
  gain_loss: number;
  cumulative_return_pct: number;
  cagr: { value: number | null; reason?: string; years?: number };
  asset_return_pct: number;
  value_curve: HistoryPoint[];
  volatility: { value: number | null; reason?: string } | null;
  max_drawdown: { value: number | null; peak_date?: string; trough_date?: string; reason?: string } | null;
}
interface PeriodUnavailable {
  available: false;
  reason: string;
  detail?: Record<string, unknown>;
}
type PeriodResult = PeriodAvailable | PeriodUnavailable;

interface BuyAndHoldResult {
  ticker: string;
  name: string | null;
  asset_class: string;
  quote_currency: string | null;
  initial_amount: number;
  periods: Record<WhatIfPeriod, PeriodResult>;
  fetch_warnings?: string[];
  sources: string[];
  methodology_es: string;
  disclaimer_es: string;
}

interface RealPositionLot {
  purchase_date: string;
  entry_date: string;
  shares: number;
  amount: number;
  current_value: number;
}
interface RealPositionAvailable {
  available: true;
  ticker: string;
  name: string | null;
  asset_class: string;
  quote_currency: string | null;
  start_date: string;
  end_date: string;
  observations: number;
  initial_amount: number;
  final_value: number;
  gain_loss: number;
  cumulative_return_pct: number;
  cagr: { value: number | null; reason?: string; methodology?: string };
  value_curve: HistoryPoint[];
  lots: RealPositionLot[];
  fetch_warnings?: string[];
  sources: string[];
  methodology_es: string;
  disclaimer_es: string;
}
interface RealPositionUnavailable {
  available: false;
  reason: string;
  ticker: string;
  name: string | null;
  asset_class: string;
  quote_currency: string | null;
}
type RealPositionResult = RealPositionAvailable | RealPositionUnavailable;

function fmtMoney(n: number | null | undefined, currency: string, na: string): string {
  if (n === null || n === undefined) return na;
  return `${currency} $${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}
function fmtSignedMoney(n: number | null | undefined, currency: string, na: string): string {
  if (n === null || n === undefined) return na;
  const sign = n >= 0 ? "+" : "-";
  return `${sign}${currency} $${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}
function fmtSignedPct(n: number | null | undefined, na: string, digits = 2): string {
  if (n === null || n === undefined) return na;
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export default function WhatIfInvestedSection({
  ticker,
  amount,
  portfolioCurrency,
  na,
  t,
  portfolioId,
  hasRealPosition = false,
}: {
  ticker: string;
  amount: number;
  portfolioCurrency: string;
  na: string;
  t: TFunction;
  portfolioId?: string;
  hasRealPosition?: boolean;
}) {
  const [period, setPeriod] = useState<WhatIfTab>("1y");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BuyAndHoldResult | null>(null);

  // Cached by exact (ticker, amount) pair — switching periods afterwards
  // never refetches (all 4 periods already came back in one response).
  const cacheRef = useRef<Map<string, BuyAndHoldResult>>(new Map());
  const reqIdRef = useRef(0);

  // "Tu posición real" (Fase 10) — a separate fetch, lazy (only on first
  // selecting the tab), never mixed into `result`/`cacheRef` above: it
  // comes from a DIFFERENT endpoint with a DIFFERENT shape (no amount,
  // no 4 periods — the user's own real purchases for this ticker).
  const [realResult, setRealResult] = useState<RealPositionResult | null>(null);
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<string | null>(null);
  const realCacheRef = useRef<Map<string, RealPositionResult>>(new Map());
  const realReqIdRef = useRef(0);

  useEffect(() => {
    if (period !== "real" || !hasRealPosition || !ticker || !portfolioId) return;
    const cacheKey = `${portfolioId}|${ticker}`;
    const cached = realCacheRef.current.get(cacheKey);
    if (cached) {
      setRealResult(cached);
      setRealError(null);
      return;
    }
    const reqId = ++realReqIdRef.current;
    setRealLoading(true);
    setRealError(null);
    portfolioExposureApi.buyAndHoldRealPosition(portfolioId, ticker)
      .then((res) => {
        if (reqId !== realReqIdRef.current) return;
        realCacheRef.current.set(cacheKey, res.data);
        setRealResult(res.data);
      })
      .catch((err) => {
        if (reqId !== realReqIdRef.current) return;
        const status = err?.response?.status ?? 0;
        const detail = err?.response?.data?.detail;
        const message =
          status === 401 ? t("portfolio.distribution.error.sessionExpired")
          : status === 422 ? (typeof detail === "string" ? detail : t("portfolio.distribution.simulate.whatIf.errorGeneric"))
          : t("portfolio.distribution.simulate.whatIf.errorGeneric");
        setRealError(message);
      })
      .finally(() => {
        if (reqId === realReqIdRef.current) setRealLoading(false);
      });
  }, [period, ticker, portfolioId, hasRealPosition, t]);

  useEffect(() => {
    if (!ticker || !Number.isFinite(amount) || amount <= 0) {
      setResult(null);
      setError(null);
      return;
    }
    const cacheKey = `${ticker}|${amount}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setResult(cached);
      setError(null);
      setPeriod("1y");
      return;
    }
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    portfolioExposureApi.buyAndHoldSimulation(ticker, amount)
      .then((res) => {
        if (reqId !== reqIdRef.current) return;
        cacheRef.current.set(cacheKey, res.data);
        setResult(res.data);
        setPeriod("1y");
      })
      .catch((err) => {
        if (reqId !== reqIdRef.current) return;
        const status = err?.response?.status ?? 0;
        const detail = err?.response?.data?.detail;
        const message =
          status === 401 ? t("portfolio.distribution.error.sessionExpired")
          : status === 422 ? (typeof detail === "string" ? detail : t("portfolio.distribution.simulate.whatIf.errorGeneric"))
          : t("portfolio.distribution.simulate.whatIf.errorGeneric");
        setError(message);
      })
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false);
      });
  }, [ticker, amount, t]);

  if (!ticker || !Number.isFinite(amount) || amount <= 0) return null;

  const isRealTab = period === "real";
  const quoteCurrency = (isRealTab ? realResult?.quote_currency : result?.quote_currency) ?? portfolioCurrency;
  const differentCurrency = isRealTab
    ? !!realResult?.quote_currency && realResult.quote_currency !== portfolioCurrency
    : !!result?.quote_currency && result.quote_currency !== portfolioCurrency;
  const current = !isRealTab && result ? result.periods[period as WhatIfPeriod] : null;
  // Guards a stale previous ticker's cached result from flashing while the
  // new ticker's fetch is still in flight (realCacheRef is keyed by
  // ticker too, but state isn't cleared on ticker change — only the
  // cache lookup is).
  const realCurrent = isRealTab && realResult && realResult.ticker === ticker ? realResult : null;

  return (
    <div className="mt-5 pt-5" style={{ borderTop: "1px solid var(--border)" }}>
      <div className="flex items-center gap-2.5 mb-1">
        <IconSquare color={GOLD} size={30}><TrendingUp className="w-4 h-4" style={{ color: GOLD }} /></IconSquare>
        <span className="font-black leading-snug" style={{ color: "var(--text)", fontSize: "var(--fs-h2)" }}>
          {t("portfolio.distribution.simulate.whatIf.title")}
        </span>
      </div>
      <p className="mb-3" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
        {t("portfolio.distribution.simulate.whatIf.subtitle")}
      </p>

      <div className="flex gap-1.5 mb-3 flex-wrap">
        {PERIODS.map((p) => {
          const pResult = result?.periods[p];
          const disabled = !!pResult && !pResult.available;
          return (
            <button
              key={p}
              onClick={() => !disabled && setPeriod(p)}
              disabled={disabled}
              title={disabled ? t(`portfolio.distribution.simulate.whatIf.periodUnavailable.${(pResult as PeriodUnavailable)?.reason}`, t("portfolio.distribution.simulate.whatIf.periodUnavailable.generic")) : undefined}
              className="rounded-lg px-3 py-1.5 text-[12px] font-bold disabled:opacity-40 disabled:cursor-not-allowed"
              style={p === period && !disabled ? { background: GOLD, color: "#1A1A1A" } : { background: "var(--raised)", color: "var(--sub)" }}
            >
              {t(`portfolio.distribution.simulate.whatIf.period.${p}`)}
            </button>
          );
        })}
        {hasRealPosition && (
          <button
            onClick={() => setPeriod("real")}
            className="rounded-lg px-3 py-1.5 text-[12px] font-bold"
            style={isRealTab ? { background: GOLD, color: "#1A1A1A" } : { background: "var(--raised)", color: "var(--sub)" }}
          >
            {t("portfolio.distribution.simulate.whatIf.period.real")}
          </button>
        )}
      </div>

      {isRealTab && (
        <p className="mb-3 text-[11.5px]" style={{ color: "var(--sub)" }}>
          {t("portfolio.distribution.simulate.whatIf.realPosition.note", { ticker })}
        </p>
      )}

      {isRealTab && realLoading && (
        <div className="flex items-center gap-2 py-6 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} />
          <span className="text-[12.5px]" style={{ color: "var(--sub)" }}>{t("portfolio.distribution.simulate.whatIf.loading")}</span>
        </div>
      )}

      {isRealTab && !realLoading && realError && (
        <div className="flex items-start gap-2 rounded-xl p-3.5" style={{ background: "rgba(224,82,82,0.08)", border: "1px solid rgba(224,82,82,0.3)" }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "#E05252" }} />
          <p className="text-[12.5px]" style={{ color: "var(--text)" }}>{realError}</p>
        </div>
      )}

      {isRealTab && !realLoading && !realError && realCurrent && !realCurrent.available && (
        <div className="flex items-start gap-2 rounded-xl p-3.5" style={{ background: "rgba(224,82,82,0.08)", border: "1px solid rgba(224,82,82,0.3)" }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "#E05252" }} />
          <p className="text-[12.5px]" style={{ color: "var(--text)" }}>
            {t(`portfolio.distribution.simulate.whatIf.periodUnavailable.${realCurrent.reason}`, t("portfolio.distribution.simulate.whatIf.periodUnavailable.generic"))}
          </p>
        </div>
      )}

      {isRealTab && !realLoading && !realError && realCurrent && realCurrent.available && (
        <div className="space-y-3.5">
          {differentCurrency && (
            <p className="text-[11.5px] flex items-start gap-1.5" style={{ color: "#E0A030" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {t("portfolio.distribution.simulate.whatIf.nativeCurrencyNote", { currency: quoteCurrency, ticker: realCurrent.ticker, portfolioCurrency })}
            </p>
          )}

          <RaisedTile>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                  {t("portfolio.distribution.simulate.whatIf.finalValue")}
                </p>
                <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-h1, 22px)" }}>
                  {fmtMoney(realCurrent.final_value, quoteCurrency, na)}
                </p>
              </div>
              <div className="text-right">
                <div className="flex items-center justify-end gap-1">
                  {realCurrent.gain_loss >= 0
                    ? <TrendingUp className="w-3.5 h-3.5" style={{ color: GOLD }} />
                    : <TrendingDown className="w-3.5 h-3.5" style={{ color: "#E05252" }} />}
                  <p className="font-bold" style={{ color: realCurrent.gain_loss >= 0 ? GOLD : "#E05252", fontSize: "var(--fs-body)" }}>
                    {fmtSignedMoney(realCurrent.gain_loss, quoteCurrency, na)}
                  </p>
                </div>
                <p className="font-semibold" style={{ color: realCurrent.gain_loss >= 0 ? GOLD : "#E05252", fontSize: "var(--fs-body-sm)" }}>
                  {fmtSignedPct(realCurrent.cumulative_return_pct, na)}
                </p>
              </div>
            </div>
          </RaisedTile>

          {(() => {
            const { a: displaySeries } = buildDisplaySeries(realCurrent.value_curve, realCurrent.value_curve, 180, []);
            return (
              <BuyAndHoldChart
                series={displaySeries}
                formatValue={(v) => `${quoteCurrency} $${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
              />
            );
          })()}

          <p className="text-[11px]" style={{ color: "var(--sub)" }}>
            {t("portfolio.distribution.simulate.whatIf.dateRange", {
              start: realCurrent.start_date, end: realCurrent.end_date, observations: realCurrent.observations,
            })}
          </p>

          <div className="grid grid-cols-2 gap-3">
            <RaisedTile>
              <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.initialAmount")}</p>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{fmtMoney(realCurrent.initial_amount, quoteCurrency, na)}</p>
            </RaisedTile>
            <RaisedTile>
              <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.cagr")}</p>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>
                {realCurrent.cagr.value !== null ? fmtSignedPct(realCurrent.cagr.value, na) : na}
              </p>
              <p className="mt-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                {realCurrent.cagr.value !== null
                  ? t("portfolio.distribution.simulate.whatIf.realPosition.cagrApprox")
                  : t("portfolio.distribution.simulate.whatIf.cagrNotAvailable")}
              </p>
            </RaisedTile>
          </div>

          {realCurrent.fetch_warnings && realCurrent.fetch_warnings.length > 0 && (
            <p className="text-[11px] flex items-start gap-1.5" style={{ color: "var(--sub)" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {t("portfolio.distribution.simulate.whatIf.fetchWarningsNote")}
            </p>
          )}

          <p className="leading-relaxed rounded-xl p-2.5" style={{ color: "var(--sub)", background: "var(--raised)", fontSize: "var(--fs-body-sm)" }}>
            {realCurrent.disclaimer_es}
          </p>

          <ExpandableSection title={t("portfolio.distribution.simulate.whatIf.realPosition.lotsToggle")}>
            <div className="space-y-2">
              {realCurrent.lots.map((lot, i) => (
                <div key={`${lot.purchase_date}-${i}`} className="grid grid-cols-3 gap-2 text-[11.5px]" style={{ color: "var(--sub)" }}>
                  <div>
                    <p style={{ fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotPurchaseDate")}</p>
                    <p style={{ color: "var(--text)" }}>{lot.purchase_date}</p>
                  </div>
                  <div>
                    <p style={{ fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotAmount")}</p>
                    <p style={{ color: "var(--text)" }}>{fmtMoney(lot.amount, quoteCurrency, na)}</p>
                  </div>
                  <div>
                    <p style={{ fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotCurrentValue")}</p>
                    <p style={{ color: "var(--text)" }}>{fmtMoney(lot.current_value, quoteCurrency, na)}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{realCurrent.methodology_es}</p>
            {realCurrent.sources?.length > 0 && (
              <>
                <p className="font-semibold mt-2" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>
                  {t("portfolio.distribution.simulate.whatIf.sourcesTitle")}
                </p>
                <ul className="list-disc pl-4" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                  {realCurrent.sources.map((s) => <li key={s}>{s}</li>)}
                </ul>
              </>
            )}
          </ExpandableSection>
        </div>
      )}

      {!isRealTab && loading && (
        <div className="flex items-center gap-2 py-6 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} />
          <span className="text-[12.5px]" style={{ color: "var(--sub)" }}>{t("portfolio.distribution.simulate.whatIf.loading")}</span>
        </div>
      )}

      {!isRealTab && !loading && error && (
        <div className="flex items-start gap-2 rounded-xl p-3.5" style={{ background: "rgba(224,82,82,0.08)", border: "1px solid rgba(224,82,82,0.3)" }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "#E05252" }} />
          <p className="text-[12.5px]" style={{ color: "var(--text)" }}>{error}</p>
        </div>
      )}

      {!isRealTab && !loading && !error && current && !current.available && (
        <div className="flex items-start gap-2 rounded-xl p-3.5" style={{ background: "rgba(224,82,82,0.08)", border: "1px solid rgba(224,82,82,0.3)" }}>
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "#E05252" }} />
          <p className="text-[12.5px]" style={{ color: "var(--text)" }}>
            {t(`portfolio.distribution.simulate.whatIf.periodUnavailable.${current.reason}`, t("portfolio.distribution.simulate.whatIf.periodUnavailable.generic"))}
          </p>
        </div>
      )}

      {!isRealTab && !loading && !error && current && current.available && (
        <div className="space-y-3.5">
          {differentCurrency && (
            <p className="text-[11.5px] flex items-start gap-1.5" style={{ color: "#E0A030" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {t("portfolio.distribution.simulate.whatIf.nativeCurrencyNote", { currency: quoteCurrency, ticker: result!.ticker, portfolioCurrency })}
            </p>
          )}

          {current.window_status === "partial" && (
            <p className="text-[11.5px] flex items-start gap-1.5" style={{ color: "#E0A030" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {t("portfolio.distribution.simulate.whatIf.windowPartial", { start: current.start_date })}
            </p>
          )}

          <RaisedTile>
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                  {t("portfolio.distribution.simulate.whatIf.finalValue")}
                </p>
                <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-h1, 22px)" }}>
                  {fmtMoney(current.final_value, quoteCurrency, na)}
                </p>
              </div>
              <div className="text-right">
                <div className="flex items-center justify-end gap-1">
                  {current.gain_loss >= 0
                    ? <TrendingUp className="w-3.5 h-3.5" style={{ color: GOLD }} />
                    : <TrendingDown className="w-3.5 h-3.5" style={{ color: "#E05252" }} />}
                  <p className="font-bold" style={{ color: current.gain_loss >= 0 ? GOLD : "#E05252", fontSize: "var(--fs-body)" }}>
                    {fmtSignedMoney(current.gain_loss, quoteCurrency, na)}
                  </p>
                </div>
                <p className="font-semibold" style={{ color: current.gain_loss >= 0 ? GOLD : "#E05252", fontSize: "var(--fs-body-sm)" }}>
                  {fmtSignedPct(current.cumulative_return_pct, na)}
                </p>
              </div>
            </div>
          </RaisedTile>

          {(() => {
            const { a: displaySeries } = buildDisplaySeries(current.value_curve, current.value_curve, 180, [
              current.max_drawdown?.peak_date, current.max_drawdown?.trough_date,
            ].filter((d): d is string => !!d));
            return (
              <BuyAndHoldChart
                series={displaySeries}
                formatValue={(v) => `${quoteCurrency} $${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
              />
            );
          })()}

          <p className="text-[11px]" style={{ color: "var(--sub)" }}>
            {t("portfolio.distribution.simulate.whatIf.dateRange", {
              start: current.start_date, end: current.end_date, observations: current.observations,
            })}
          </p>

          <div className="grid grid-cols-2 gap-3">
            <RaisedTile>
              <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.initialAmount")}</p>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{fmtMoney(result!.initial_amount, quoteCurrency, na)}</p>
            </RaisedTile>
            <RaisedTile>
              <p className="mb-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{t("portfolio.distribution.simulate.whatIf.cagr")}</p>
              <p className="font-black" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>
                {current.cagr.value !== null ? fmtSignedPct(current.cagr.value, na) : na}
              </p>
              {current.cagr.value === null && (
                <p className="mt-1" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                  {t("portfolio.distribution.simulate.whatIf.cagrNotAvailable")}
                </p>
              )}
            </RaisedTile>
          </div>

          {result!.fetch_warnings && result!.fetch_warnings.length > 0 && (
            <p className="text-[11px] flex items-start gap-1.5" style={{ color: "var(--sub)" }}>
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              {t("portfolio.distribution.simulate.whatIf.fetchWarningsNote")}
            </p>
          )}

          <p className="leading-relaxed rounded-xl p-2.5" style={{ color: "var(--sub)", background: "var(--raised)", fontSize: "var(--fs-body-sm)" }}>
            {result!.disclaimer_es}
          </p>

          <ExpandableSection title={t("portfolio.distribution.simulate.whatIf.methodologyToggle")}>
            <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{result!.methodology_es}</p>
            {result!.sources?.length > 0 && (
              <>
                <p className="font-semibold mt-2" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>
                  {t("portfolio.distribution.simulate.whatIf.sourcesTitle")}
                </p>
                <ul className="list-disc pl-4" style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>
                  {result!.sources.map((s) => <li key={s}>{s}</li>)}
                </ul>
              </>
            )}
          </ExpandableSection>
        </div>
      )}
    </div>
  );
}
