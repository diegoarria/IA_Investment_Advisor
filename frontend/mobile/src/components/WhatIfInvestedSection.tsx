// Nuvos Plus — Fase 9/10 (paridad Web): "¿Qué habría pasado si hubieras
// invertido?", dentro de Antes de invertir — mismo endpoint y contrato
// que frontend/web/src/components/portfolio/WhatIfInvestedSection.tsx.
// Usa el ticker/monto YA elegidos arriba (props) — nunca pide
// seleccionarlos de nuevo. Estrictamente una capa de presentación sobre
// POST /api/portfolio-exposure/buy-and-hold-simulation (y, para "Tu
// posición real", /{portfolioId}/buy-and-hold-simulation/real-position)
// — cada capital inicial, valor final, ganancia/pérdida, % acumulado,
// CAGR y punto de la curva mostrado aquí se lee verbatim de esa
// respuesta. Nada aquí recalcula un retorno o una tasa anualizada.
//
// A diferencia de la pestaña "Historia" (que compara dos composiciones
// DEL PORTAFOLIO), esta sección es una compra única e hipotética de UN
// SOLO activo, sin relación con el portafolio real — las dos vistas
// nunca muestran el mismo número.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { portfolioExposureApi } from "../lib/api";
import type { HistoryPoint } from "../lib/historyChartDownsample";
import { buildDisplaySeries } from "../lib/historyChartDownsample";
import BuyAndHoldChart from "./BuyAndHoldChart";
import { Expandable } from "./distribution/shared";
import type { Colors } from "../lib/ThemeContext";

const GOLD = "#00e887";

export type WhatIfPeriod = "ytd" | "1y" | "3y" | "5y";
const PERIODS: WhatIfPeriod[] = ["ytd", "1y", "3y", "5y"];
type WhatIfTab = WhatIfPeriod | "real";
type TFunc = (key: string, options?: Record<string, unknown>) => string;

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
interface PeriodUnavailable { available: false; reason: string; detail?: Record<string, unknown> }
type PeriodResult = PeriodAvailable | PeriodUnavailable;

interface BuyAndHoldResult {
  ticker: string; name: string | null; asset_class: string; quote_currency: string | null;
  initial_amount: number; periods: Record<WhatIfPeriod, PeriodResult>;
  fetch_warnings?: string[]; sources: string[]; methodology_es: string; disclaimer_es: string;
}

interface RealPositionLot { purchase_date: string; entry_date: string; shares: number; amount: number; current_value: number }
interface RealPositionAvailable {
  available: true; ticker: string; name: string | null; asset_class: string; quote_currency: string | null;
  start_date: string; end_date: string; observations: number; initial_amount: number; final_value: number;
  gain_loss: number; cumulative_return_pct: number; cagr: { value: number | null; reason?: string; methodology?: string };
  value_curve: HistoryPoint[]; lots: RealPositionLot[]; fetch_warnings?: string[]; sources: string[];
  methodology_es: string; disclaimer_es: string;
}
interface RealPositionUnavailable { available: false; reason: string; ticker: string; name: string | null; asset_class: string; quote_currency: string | null }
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
  ticker, amount, portfolioCurrency, na, t, portfolioId, hasRealPosition = false, colors,
}: {
  ticker: string; amount: number; portfolioCurrency: string; na: string; t: TFunc;
  portfolioId?: string; hasRealPosition?: boolean; colors: Colors;
}) {
  const [period, setPeriod] = useState<WhatIfTab>("1y");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BuyAndHoldResult | null>(null);
  const cacheRef = useRef<Map<string, BuyAndHoldResult>>(new Map());
  const reqIdRef = useRef(0);

  const [realResult, setRealResult] = useState<RealPositionResult | null>(null);
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<string | null>(null);
  const realCacheRef = useRef<Map<string, RealPositionResult>>(new Map());
  const realReqIdRef = useRef(0);

  useEffect(() => {
    if (period !== "real" || !hasRealPosition || !ticker || !portfolioId) return;
    const cacheKey = `${portfolioId}|${ticker}`;
    const cached = realCacheRef.current.get(cacheKey);
    if (cached) { setRealResult(cached); setRealError(null); return; }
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
        setRealError(status === 422 && typeof detail === "string" ? detail : t("portfolio.distribution.simulate.whatIf.errorGeneric"));
      })
      .finally(() => { if (reqId === realReqIdRef.current) setRealLoading(false); });
  }, [period, ticker, portfolioId, hasRealPosition, t]);

  useEffect(() => {
    if (!ticker || !Number.isFinite(amount) || amount <= 0) { setResult(null); setError(null); return; }
    const cacheKey = `${ticker}|${amount}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) { setResult(cached); setError(null); setPeriod("1y"); return; }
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
        setError(status === 422 && typeof detail === "string" ? detail : t("portfolio.distribution.simulate.whatIf.errorGeneric"));
      })
      .finally(() => { if (reqId === reqIdRef.current) setLoading(false); });
  }, [ticker, amount, t]);

  if (!ticker || !Number.isFinite(amount) || amount <= 0) return null;

  const isRealTab = period === "real";
  const quoteCurrency = (isRealTab ? realResult?.quote_currency : result?.quote_currency) ?? portfolioCurrency;
  const differentCurrency = isRealTab
    ? !!realResult?.quote_currency && realResult.quote_currency !== portfolioCurrency
    : !!result?.quote_currency && result.quote_currency !== portfolioCurrency;
  const current = !isRealTab && result ? result.periods[period as WhatIfPeriod] : null;
  const realCurrent = isRealTab && realResult && realResult.ticker === ticker ? realResult : null;

  return (
    <View style={{ marginTop: 14, paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 }}>
        <View style={{ width: 30, height: 30, borderRadius: 10, backgroundColor: GOLD + "22", alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="trending-up" size={15} color={GOLD} />
        </View>
        <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, flex: 1 }}>
          {t("portfolio.distribution.simulate.whatIf.title")}
        </Text>
      </View>
      <Text style={{ fontSize: 12, color: colors.textSub, marginBottom: 10 }}>
        {t("portfolio.distribution.simulate.whatIf.subtitle")}
      </Text>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
        {PERIODS.map((p) => {
          const pResult = result?.periods[p];
          const disabled = !!pResult && !pResult.available;
          return (
            <TouchableOpacity
              key={p}
              onPress={() => !disabled && setPeriod(p)}
              disabled={disabled}
              style={[styles.periodChip, { backgroundColor: p === period && !disabled ? GOLD : colors.bgRaised ?? colors.card, opacity: disabled ? 0.4 : 1 }]}
              activeOpacity={0.8}
            >
              <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: p === period && !disabled ? "#04211a" : colors.textSub }}>
                {t(`portfolio.distribution.simulate.whatIf.period.${p}`)}
              </Text>
            </TouchableOpacity>
          );
        })}
        {hasRealPosition && (
          <TouchableOpacity
            onPress={() => setPeriod("real")}
            style={[styles.periodChip, { backgroundColor: isRealTab ? GOLD : colors.bgRaised ?? colors.card }]}
            activeOpacity={0.8}
          >
            <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: isRealTab ? "#04211a" : colors.textSub }}>
              {t("portfolio.distribution.simulate.whatIf.period.real")}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {isRealTab && (
        <Text style={{ fontSize: 11, color: colors.textSub, marginBottom: 8 }}>
          {t("portfolio.distribution.simulate.whatIf.realPosition.note", { ticker })}
        </Text>
      )}

      {isRealTab && realLoading && (
        <View style={{ paddingVertical: 24, alignItems: "center" }}><ActivityIndicator color={GOLD} /></View>
      )}
      {isRealTab && !realLoading && !!realError && (
        <Text style={{ fontSize: 12, color: "#E0A030" }}>{realError}</Text>
      )}
      {isRealTab && !realLoading && !realError && realCurrent && !realCurrent.available && (
        <Text style={{ fontSize: 12, color: "#E0A030" }}>
          {t(`portfolio.distribution.simulate.whatIf.periodUnavailable.${realCurrent.reason}`)}
        </Text>
      )}

      {isRealTab && !realLoading && !realError && realCurrent && realCurrent.available && (
        <WhatIfResultBody
          finalValue={realCurrent.final_value} gainLoss={realCurrent.gain_loss} cumulativeReturnPct={realCurrent.cumulative_return_pct}
          valueCurve={realCurrent.value_curve} startDate={realCurrent.start_date} endDate={realCurrent.end_date} observations={realCurrent.observations}
          initialAmount={realCurrent.initial_amount}
          cagrValue={realCurrent.cagr.value} cagrNote={realCurrent.cagr.value !== null ? t("portfolio.distribution.simulate.whatIf.realPosition.cagrApprox") : t("portfolio.distribution.simulate.whatIf.cagrNotAvailable")}
          differentCurrency={differentCurrency} quoteCurrency={quoteCurrency} na={na} t={t} colors={colors} ticker={realCurrent.ticker} portfolioCurrency={portfolioCurrency}
          fetchWarnings={realCurrent.fetch_warnings} disclaimer={realCurrent.disclaimer_es} methodology={realCurrent.methodology_es} sources={realCurrent.sources}
          windowStatus={null} windowStart={null}
          lotsSection={(
            <Expandable title={t("portfolio.distribution.simulate.whatIf.realPosition.lotsToggle")} colors={colors}>
              {realCurrent.lots.map((lot, i) => (
                <View key={`${lot.purchase_date}-${i}`} style={styles.lotRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotPurchaseDate")}</Text>
                    <Text style={{ fontSize: 11.5, color: colors.text }}>{lot.purchase_date}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotAmount")}</Text>
                    <Text style={{ fontSize: 11.5, color: colors.text }}>{fmtMoney(lot.amount, quoteCurrency, na)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("portfolio.distribution.simulate.whatIf.realPosition.lotCurrentValue")}</Text>
                    <Text style={{ fontSize: 11.5, color: colors.text }}>{fmtMoney(lot.current_value, quoteCurrency, na)}</Text>
                  </View>
                </View>
              ))}
            </Expandable>
          )}
        />
      )}

      {!isRealTab && loading && (
        <View style={{ paddingVertical: 24, alignItems: "center" }}><ActivityIndicator color={GOLD} /></View>
      )}
      {!isRealTab && !loading && !!error && <Text style={{ fontSize: 12, color: "#E0A030" }}>{error}</Text>}
      {!isRealTab && !loading && !error && current && !current.available && (
        <Text style={{ fontSize: 12, color: "#E0A030" }}>
          {t(`portfolio.distribution.simulate.whatIf.periodUnavailable.${current.reason}`)}
        </Text>
      )}

      {!isRealTab && !loading && !error && current && current.available && result && (
        <WhatIfResultBody
          finalValue={current.final_value} gainLoss={current.gain_loss} cumulativeReturnPct={current.cumulative_return_pct}
          valueCurve={current.value_curve} startDate={current.start_date} endDate={current.end_date} observations={current.observations}
          initialAmount={result.initial_amount}
          cagrValue={current.cagr.value} cagrNote={current.cagr.value === null ? t("portfolio.distribution.simulate.whatIf.cagrNotAvailable") : null}
          differentCurrency={differentCurrency} quoteCurrency={quoteCurrency} na={na} t={t} colors={colors} ticker={result.ticker} portfolioCurrency={portfolioCurrency}
          fetchWarnings={result.fetch_warnings} disclaimer={result.disclaimer_es} methodology={result.methodology_es} sources={result.sources}
          windowStatus={current.window_status} windowStart={current.start_date}
        />
      )}
    </View>
  );
}

function WhatIfResultBody({
  finalValue, gainLoss, cumulativeReturnPct, valueCurve, startDate, endDate, observations, initialAmount,
  cagrValue, cagrNote, differentCurrency, quoteCurrency, na, t, colors, ticker, portfolioCurrency,
  fetchWarnings, disclaimer, methodology, sources, windowStatus, windowStart, lotsSection,
}: {
  finalValue: number; gainLoss: number; cumulativeReturnPct: number; valueCurve: HistoryPoint[];
  startDate: string; endDate: string; observations: number; initialAmount: number;
  cagrValue: number | null; cagrNote: string | null; differentCurrency: boolean; quoteCurrency: string; na: string;
  t: TFunc; colors: Colors; ticker: string; portfolioCurrency: string;
  fetchWarnings?: string[]; disclaimer: string; methodology: string; sources: string[];
  windowStatus: "full" | "partial" | null; windowStart: string | null; lotsSection?: React.ReactNode;
}) {
  const gainPositive = gainLoss >= 0;
  const { a: displaySeries } = buildDisplaySeries(valueCurve, valueCurve, 180, []);
  return (
    <View style={{ gap: 10 }}>
      {differentCurrency && (
        <Text style={{ fontSize: 11, color: "#E0A030" }}>
          {t("portfolio.distribution.simulate.whatIf.nativeCurrencyNote", { currency: quoteCurrency, ticker, portfolioCurrency })}
        </Text>
      )}
      {windowStatus === "partial" && !!windowStart && (
        <Text style={{ fontSize: 11, color: "#E0A030" }}>
          {t("portfolio.distribution.simulate.whatIf.windowPartial", { start: windowStart })}
        </Text>
      )}

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 8 }}>
          <View>
            <Text style={{ fontSize: 10.5, color: colors.textMuted, textTransform: "uppercase", fontFamily: "DMSans_700Bold" }}>
              {t("portfolio.distribution.simulate.whatIf.finalValue")}
            </Text>
            <Text style={{ fontSize: 20, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginTop: 2 }}>
              {fmtMoney(finalValue, quoteCurrency, na)}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Ionicons name={gainPositive ? "trending-up" : "trending-down"} size={13} color={gainPositive ? GOLD : "#E05252"} />
              <Text style={{ fontSize: 13, fontFamily: "DMSans_700Bold", color: gainPositive ? GOLD : "#E05252" }}>
                {fmtSignedMoney(gainLoss, quoteCurrency, na)}
              </Text>
            </View>
            <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: gainPositive ? GOLD : "#E05252" }}>
              {fmtSignedPct(cumulativeReturnPct, na)}
            </Text>
          </View>
        </View>
      </View>

      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <BuyAndHoldChart series={displaySeries} colors={colors} formatValue={(v) => `${quoteCurrency} $${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`} />
      </View>

      <Text style={{ fontSize: 10.5, color: colors.textMuted }}>
        {t("portfolio.distribution.simulate.whatIf.dateRange", { start: startDate, end: endDate, observations })}
      </Text>

      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, flex: 1 }]}>
          <Text style={{ fontSize: 10.5, color: colors.textMuted, textTransform: "uppercase", fontFamily: "DMSans_700Bold" }}>
            {t("portfolio.distribution.simulate.whatIf.initialAmount")}
          </Text>
          <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginTop: 4 }}>{fmtMoney(initialAmount, quoteCurrency, na)}</Text>
        </View>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, flex: 1 }]}>
          <Text style={{ fontSize: 10.5, color: colors.textMuted, textTransform: "uppercase", fontFamily: "DMSans_700Bold" }}>
            {t("portfolio.distribution.simulate.whatIf.cagr")}
          </Text>
          <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginTop: 4 }}>
            {cagrValue !== null ? fmtSignedPct(cagrValue, na) : na}
          </Text>
          {!!cagrNote && <Text style={{ fontSize: 10, color: colors.textMuted, marginTop: 2 }}>{cagrNote}</Text>}
        </View>
      </View>

      {!!fetchWarnings?.length && (
        <Text style={{ fontSize: 10.5, color: colors.textMuted }}>{t("portfolio.distribution.simulate.whatIf.fetchWarningsNote")}</Text>
      )}

      <Text style={{ fontSize: 11.5, color: colors.textSub, backgroundColor: colors.bgRaised ?? colors.card, borderRadius: 12, padding: 10, lineHeight: 16 }}>
        {disclaimer}
      </Text>

      {lotsSection}

      <Expandable title={t("portfolio.distribution.simulate.whatIf.methodologyToggle")} colors={colors}>
        <Text style={{ fontSize: 12, color: colors.textSub, lineHeight: 17 }}>{methodology}</Text>
        {sources?.length > 0 && (
          <>
            <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text, marginTop: 6 }}>
              {t("portfolio.distribution.simulate.whatIf.sourcesTitle")}
            </Text>
            {sources.map((s) => <Text key={s} style={{ fontSize: 11, color: colors.textSub }}>· {s}</Text>)}
          </>
        )}
      </Expandable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, padding: 12, borderWidth: 1 },
  periodChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  lotRow: { flexDirection: "row", gap: 8, paddingVertical: 6 },
});
