// Nuvos Plus — Fase 9A: Distribución dentro de Portafolio en mobile.
// Mismo backend, mismo contrato y la misma disciplina de honestidad
// financiera que la web (frontend/web/src/components/portfolio/
// PortfolioDistribution.tsx) — este archivo nunca recalcula nada, solo
// re-presenta lo que GET /api/portfolio-exposure/{portfolio_id} y su
// /pulse ya devuelven. "Antes de invertir"/Historia deliberadamente no
// incluidos todavía (fuera del alcance de esta fase).
import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, AppState, type AppStateStatus } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import StockAvatar from "./StockAvatar";
import { portfolioExposureApi } from "../lib/api";
import { useTheme, type Colors } from "../lib/ThemeContext";
import { buildObservationCopy, type PortfolioInsight } from "../lib/primaryInsight";
import { selectResumenObservation, buildPulseObservationCopy, type PulseCompareResult } from "../lib/pulseObservation";
import { createRequestGuard } from "../lib/requestGuard";
import { shouldSilentlyRefresh } from "../lib/appResumeRefreshGuard";
import PositionsView from "./distribution/PositionsView";
import SectorsView from "./distribution/SectorsView";
import GeographyView from "./distribution/GeographyView";

// P0 audit (2026-12-09): matches service.py's own 60s response cache TTL
// (_TTL_RESPONSE_S) — no point refreshing more often than the backend
// itself would return new data for.
const EXPOSURE_STALE_MS = 60_000;

const GOLD = "#00e887"; // mismo verde de marca que el resto de la app — nunca el dorado de Radar.

type Position = {
  ticker: string; name: string | null; asset_class: "equity" | "etf" | "unknown";
  shares: number; avg_price: number; cost_basis: number;
  market_value: number | null; verifiable: boolean; unverifiable_reason: string | null;
  quote_currency: string | null; sector: string | null; country: string | null;
  etf_company: string | null; price: number | null; weight_pct: number | null;
};

type ExposureResponse = {
  portfolio_id: string; portfolio_name: string | null; currency: string;
  valuation: {
    total_value_verified: number | null; total_cost_basis_all_positions: number;
    position_count: number; verified_position_count: number; unverifiable_position_count: number;
    valuation_coverage_pct: number | null;
  };
  positions: Position[];
  composition: { equity_value: number; equity_pct: number | null; etf_value: number; etf_pct: number | null; unknown_asset_value_cost_basis: number };
  sector_exposure: {
    by_sector: { sector: string; value: number; pct_of_verified_total: number | null }[];
    coverage_pct: number | null; unclassified_value: number; non_equity_style_value: number; eligible_for_sector_value: number;
  };
  geographic_exposure: {
    by_country: { country: string; value: number; pct_of_asset_class_value: number | null; asset_class_total_value: number; methodology: "equity_domicile" | "etf_underlying" }[];
    equity_domicile_coverage_pct: number | null; etf_underlying_coverage_pct: number | null; etf_non_applicable_value: number; note_es: string;
  };
  // Was missing from this type entirely (2026-12-09 redesign) — the
  // backend has always returned it (same contract as Web's
  // ExposureResponse), just never consumed on this platform before now.
  concentration: { top_positions: { ticker: string; name: string | null; weight_pct: number }[]; largest_single_position_pct: number | null };
  insights: PortfolioInsight[];
  unverifiable_positions: { ticker: string; reason: string | null }[];
};

type ScreenMode = "resumen" | "entender";
type Dimension = "posiciones" | "sectores" | "geografia";
type TFunc = (key: string, options?: Record<string, unknown>) => string;

function fmtMoney(n: number | null, currency: string, na: string): string {
  if (n === null || !Number.isFinite(n)) return na;
  return new Intl.NumberFormat("es-MX", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
}
function fmtPct(n: number | null, na: string): string {
  if (n === null || !Number.isFinite(n)) return na;
  return `${n.toFixed(1)}%`;
}

export default function PortfolioDistribution({ portfolioId }: { portfolioId: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const lang: "es" | "en" = i18n.language?.startsWith("en") ? "en" : "es";
  const na = t("portfolio.distribution.na");

  const [data, setData] = useState<ExposureResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [pulseResult, setPulseResult] = useState<PulseCompareResult | null>(null);
  const [view, setView] = useState<ScreenMode>("resumen");
  const [dimension, setDimension] = useState<Dimension>("posiciones");

  // P0 audit (2026-12-09): background/foreground silent refresh. The guard
  // gives out-of-order protection (a stale response can never land after a
  // newer fetch or a portfolio switch); fetchInFlightRef blocks duplicate
  // concurrent requests between the main fetch and a silent refresh;
  // lastFetchedAtRef drives the staleness check so returning from
  // background with fresh-enough data makes zero network calls.
  const exposureGuardRef = useRef(createRequestGuard());
  const fetchInFlightRef = useRef(false);
  const lastFetchedAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setPulseResult(null);
    portfolioExposureApi.getPulse(portfolioId || "default", "month_end")
      .then((res) => { if (!cancelled) setPulseResult(res.data); })
      .catch(() => { if (!cancelled) setPulseResult(null); });
    return () => { cancelled = true; };
  }, [portfolioId]);

  useEffect(() => {
    exposureGuardRef.current.invalidate(); // any fetch for the PREVIOUS portfolio stops being current
    lastFetchedAtRef.current = 0;
    setLoading(true);
    setError(null);
    setView("resumen");
    setDimension("posiciones");
    const reqId = exposureGuardRef.current.next();
    fetchInFlightRef.current = true;
    portfolioExposureApi.get(portfolioId || "default")
      .then((res) => {
        if (!exposureGuardRef.current.isCurrent(reqId)) return;
        setData(res.data);
        lastFetchedAtRef.current = Date.now();
      })
      .catch((err) => {
        if (!exposureGuardRef.current.isCurrent(reqId)) return;
        const status = err?.response?.status ?? 0;
        const message =
          status === 404 ? t("portfolio.distribution.error.notFound")
          : status === 401 ? t("portfolio.distribution.error.sessionExpired")
          : t("portfolio.distribution.error.generic");
        setError({ status, message });
      })
      .finally(() => {
        fetchInFlightRef.current = false;
        if (exposureGuardRef.current.isCurrent(reqId)) setLoading(false);
      });
    // Unmount (not just a portfolioId change) must also stop this request
    // from ever being "current" again — otherwise a response resolving
    // after the whole screen unmounted would still call setState on it.
    return () => { exposureGuardRef.current.invalidate(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolioId]);

  // Silent refresh: never touches `loading` (no spinner, no screen reset)
  // and never clears `data` up front — the last valid exposure stays on
  // screen the whole time. A failed refresh leaves everything exactly as
  // it was (including `error`, if one was already showing) and leaves
  // lastFetchedAtRef stale, so the very next app-active transition retries
  // automatically — no separate "retry" UI needed.
  const silentRefreshExposure = useCallback(() => {
    if (!shouldSilentlyRefresh({ lastFetchedAt: lastFetchedAtRef.current, now: Date.now(), staleMs: EXPOSURE_STALE_MS, inFlight: fetchInFlightRef.current })) return;
    const reqId = exposureGuardRef.current.next();
    fetchInFlightRef.current = true;
    portfolioExposureApi.get(portfolioId || "default")
      .then((res) => {
        if (!exposureGuardRef.current.isCurrent(reqId)) return;
        setData(res.data);
        setError(null); // a successful background refresh clears any previously-shown error
        lastFetchedAtRef.current = Date.now();
      })
      .catch(() => {})
      .finally(() => { fetchInFlightRef.current = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [portfolioId]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") silentRefreshExposure();
    });
    return () => sub.remove();
  }, [silentRefreshExposure]);

  if (loading) {
    return (
      <View style={{ paddingVertical: 60, alignItems: "center", gap: 10 }}>
        <ActivityIndicator color={GOLD} />
        <Text style={{ color: colors.textMuted, fontSize: 13 }}>{t("portfolio.distribution.loading")}</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: "#E0525240" }]}>
        <Ionicons name="warning-outline" size={22} color="#E05252" />
        <Text style={{ color: colors.textSub, fontSize: 13, textAlign: "center", marginTop: 8 }}>{error.message}</Text>
      </View>
    );
  }

  if (!data) return null;

  const { valuation, currency, unverifiable_positions } = data;
  const isEmpty = valuation.position_count === 0;

  if (isEmpty) {
    return (
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={{ color: colors.textMuted, fontSize: 13, textAlign: "center" }}>
          {t("portfolio.distribution.summary.emptyPortfolio")}
        </Text>
      </View>
    );
  }

  if (view === "entender") {
    return (
      <EntenderView
        data={data} dimension={dimension} setDimension={setDimension}
        onBack={() => setView("resumen")} colors={colors} t={t} na={na} currency={currency} lang={lang}
      />
    );
  }

  const observation = selectResumenObservation(data.insights, pulseResult);

  return (
    <ScrollView contentContainerStyle={{ gap: 12, paddingBottom: 24 }}>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border, borderTopWidth: 3, borderTopColor: GOLD }]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 6 }}>
          <Text style={{ fontSize: 24, fontWeight: "900", color: colors.text }}>
            {valuation.total_value_verified !== null ? fmtMoney(valuation.total_value_verified, currency, na) : na}
          </Text>
          <Text style={{ fontSize: 12.5, color: colors.textSub }}>
            {t("portfolio.distribution.summary.positionsCount", { count: valuation.position_count })}
          </Text>
        </View>

        {unverifiable_positions.length > 0 && (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, marginTop: 8 }}>
            <Ionicons name="alert-circle-outline" size={14} color="#E0A030" style={{ marginTop: 1 }} />
            <Text style={{ fontSize: 12, color: "#E0A030", flex: 1 }}>
              {t("portfolio.distribution.summary.unverifiableNote", { count: unverifiable_positions.length })}
            </Text>
          </View>
        )}
      </View>

      {/* Observación principal: Pulse si hay comparación válida y relevante, estática si no */}
      {observation.source === "pulse" && (
        <PulseObservationCard pulse={observation.pulse} lang={lang} colors={colors} />
      )}
      {observation.source === "static" && observation.insight && (
        <StaticObservationCard insight={observation.insight} lang={lang} colors={colors} />
      )}

      <TouchableOpacity
        onPress={() => setView("entender")}
        style={[styles.card, styles.row, { backgroundColor: colors.card, borderColor: colors.border, justifyContent: "space-between" }]}
        activeOpacity={0.8}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={{ width: 34, height: 34, borderRadius: 11, backgroundColor: GOLD + "22", alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="pie-chart" size={16} color={GOLD} />
          </View>
          <Text style={{ fontSize: 14, fontWeight: "800", color: colors.text }}>
            {t("portfolio.distribution.summary.actionUnderstand")}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </TouchableOpacity>
    </ScrollView>
  );
}

function PulseObservationCard({ pulse, lang, colors }: { pulse: Extract<PulseCompareResult, { available: true }>; lang: "es" | "en"; colors: Colors }) {
  const copy = buildPulseObservationCopy(pulse, lang);
  if (!copy) return null;
  const up = copy.delta_pp >= 0;
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 }}>
        <Ionicons name="pulse" size={13} color={GOLD} />
        <Text style={{ fontSize: 10.5, fontWeight: "800", color: GOLD, textTransform: "uppercase", letterSpacing: 0.3 }}>Nuvos Pulse</Text>
      </View>
      <Text style={{ fontSize: 14, fontWeight: "700", color: colors.text }}>{copy.headline}</Text>
      <Text style={{ fontSize: 12.5, color: colors.textSub, marginTop: 4 }}>{copy.explanation}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 }}>
        <Ionicons name={up ? "arrow-up" : "arrow-down"} size={13} color={up ? colors.up : colors.down} />
        <Text style={{ fontSize: 12, fontWeight: "700", color: up ? colors.up : colors.down }}>
          {fmtPct(copy.before_pct, "—")} → {fmtPct(copy.after_pct, "—")}
        </Text>
      </View>
      <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 6, fontStyle: "italic" }}>{copy.causalityNote}</Text>
    </View>
  );
}

function StaticObservationCard({ insight, lang, colors }: { insight: PortfolioInsight; lang: "es" | "en"; colors: Colors }) {
  const copy = buildObservationCopy(insight, lang);
  return (
    <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <Text style={{ fontSize: 14, fontWeight: "700", color: colors.text }}>{copy.headline}</Text>
      {!!copy.explanation && <Text style={{ fontSize: 12.5, color: colors.textSub, marginTop: 4 }}>{copy.explanation}</Text>}
    </View>
  );
}

function EntenderView({ data, dimension, setDimension, onBack, colors, t, na, currency, lang }: {
  data: ExposureResponse; dimension: Dimension; setDimension: (d: Dimension) => void; onBack: () => void;
  colors: Colors; t: TFunc; na: string; currency: string; lang: "es" | "en";
}) {
  const { positions, sector_exposure, geographic_exposure, unverifiable_positions } = data;

  return (
    <ScrollView contentContainerStyle={{ gap: 10, paddingBottom: 24 }}>
      <View style={styles.row}>
        <TouchableOpacity onPress={onBack} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Ionicons name="chevron-back" size={18} color={colors.textMuted} />
          <Text style={{ fontSize: 13, color: colors.textMuted }}>{t("portfolio.distribution.nav.backToSummary")}</Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.segmented, { backgroundColor: colors.bgRaised ?? colors.card, borderColor: colors.border }]}>
        {([
          { key: "posiciones" as const, label: t("portfolio.distribution.dimensionSelector.positions") },
          { key: "sectores" as const, label: t("portfolio.distribution.dimensionSelector.sectors") },
          { key: "geografia" as const, label: t("portfolio.distribution.dimensionSelector.geography") },
        ]).map((o) => (
          <TouchableOpacity
            key={o.key}
            onPress={() => setDimension(o.key)}
            style={[styles.segment, dimension === o.key && { backgroundColor: GOLD }]}
            activeOpacity={0.8}
          >
            <Text style={{ fontSize: 12.5, fontWeight: "800", color: dimension === o.key ? "#04211a" : colors.textMuted }}>{o.label}</Text>
          </TouchableOpacity>
        ))}
      </View>


      {dimension === "posiciones" && (
        <PositionsView
          positions={positions}
          topPositions={data.concentration.top_positions}
          largestPct={data.concentration.largest_single_position_pct}
          totalValue={data.valuation.total_value_verified}
          positionCount={data.valuation.position_count}
          currency={currency}
          na={na}
          t={t}
          colors={colors}
        />
      )}

      {dimension === "sectores" && (
        <SectorsView
          bySector={sector_exposure.by_sector}
          coveragePct={sector_exposure.coverage_pct}
          positions={positions}
          insights={data.insights}
          currency={currency}
          na={na}
          t={t}
          lang={lang}
          colors={colors}
        />
      )}

      {dimension === "geografia" && (
        <GeographyView
          byCountry={geographic_exposure.by_country}
          etfCoveragePct={geographic_exposure.etf_underlying_coverage_pct}
          equityCoveragePct={geographic_exposure.equity_domicile_coverage_pct}
          nonApplicableValue={geographic_exposure.etf_non_applicable_value}
          currency={currency}
          na={na}
          t={t}
          colors={colors}
        />
      )}

      {unverifiable_positions.length > 0 && (
        <View style={{ gap: 4, marginTop: 4 }}>
          <Text style={{ fontSize: 12.5, fontWeight: "800", color: colors.text }}>{t("portfolio.distribution.unverifiable.title")}</Text>
          {unverifiable_positions.map((u) => (
            <Text key={u.ticker} style={{ fontSize: 12, color: colors.textSub }}>
              {u.ticker} — {t(`portfolio.distribution.unverifiable.reason.${u.reason}`)}
            </Text>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, padding: 14, borderWidth: 1 },
  row: { flexDirection: "row", alignItems: "center" },
  segmented: { flexDirection: "row", borderRadius: 12, padding: 3, borderWidth: 1, gap: 2 },
  segment: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: "center" },
});
