"use client";

// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab.
//
// "Un espacio de experimentación financiera" (Diego, 2026-12-18) — build,
// edit and compare HYPOTHETICAL ETF baskets. Nothing here is the user's
// real portfolio: no portfolioId, nothing persisted (baskets live only in
// this component's state — see src/lib/portfolioLab.ts's module docstring
// for why that's a documented Fase 2B limitation, not an oversight).
//
// Reuses the exact same visual language as the rest of ETF Intelligence
// (GlowCard/Eyebrow/IconSquare) and RADAR_GREEN (#16A34A) — Diego's own
// requested accent for this screen, already a named export in the shared
// UI system rather than a new hardcoded color.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2, Loader2, AlertTriangle, Search, Scale, Layers, TrendingUp, Globe2 } from "lucide-react";
import { GlowCard, Eyebrow, RADAR_GREEN } from "@/components/subvaluadas/radarUi";
import StockAvatar from "@/components/StockAvatar";
import { etfApi, portfolioLabApi } from "@/lib/api";
import {
  addPosition, createEmptyPortfolio, isReadyToAnalyze, removePosition, setWeight,
  toAnalyzeRequest, weightSum, MAX_LAB_POSITIONS, type LabPortfolio,
} from "@/lib/portfolioLab";

type AnalyzeResult = Awaited<ReturnType<typeof portfolioLabApi.analyze>>["data"];
type SearchResult = { symbol: string; name: string };

const DEBOUNCE_MS = 350;

function AddEtfSearch({ portfolio, onAdd }: { portfolio: LabPortfolio; onAdd: (ticker: string) => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (q.trim().length < 1) { setResults([]); return; }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      etfApi.search(q, 8, 0).then((res) => setResults(res.data.results ?? [])).catch(() => setResults([])).finally(() => setLoading(false));
    }, DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [q]);

  if (portfolio.positions.length >= MAX_LAB_POSITIONS) {
    return <p className="text-[12px]" style={{ color: "var(--muted)" }}>{t("etf.lab.maxPositionsReached", { max: MAX_LAB_POSITIONS })}</p>;
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("etf.lab.addEtfPlaceholder")}
          className="w-full bg-transparent text-sm outline-none"
          style={{ color: "var(--text)" }}
        />
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: "var(--muted)" }} />}
      </div>
      {results.length > 0 && (
        <div className="absolute z-10 mt-1 w-full rounded-xl overflow-hidden" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
          {results.map((r) => (
            <button
              key={r.symbol}
              onClick={() => { onAdd(r.symbol); setQ(""); setResults([]); }}
              disabled={portfolio.positions.some((p) => p.ticker === r.symbol.toUpperCase())}
              className="w-full text-left px-3 py-2 flex items-center gap-2 disabled:opacity-40"
              style={{ borderBottom: "1px solid var(--border)" }}
            >
              <StockAvatar ticker={r.symbol} px={22} />
              <span className="text-sm font-bold" style={{ color: "var(--text)" }}>{r.symbol}</span>
              <span className="text-[12px] truncate" style={{ color: "var(--sub)" }}>{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function WeightRow({ position, onWeightChange, onRemove }: { position: { ticker: string; weightPct: number }; onWeightChange: (w: number) => void; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <StockAvatar ticker={position.ticker} px={28} />
      <span className="text-sm font-bold w-16 shrink-0" style={{ color: "var(--text)" }}>{position.ticker}</span>
      <input
        type="range" min={0} max={100} step={0.5} value={position.weightPct}
        onChange={(e) => onWeightChange(parseFloat(e.target.value))}
        className="flex-1 accent-current"
        style={{ accentColor: RADAR_GREEN }}
      />
      <span className="text-sm font-semibold w-14 text-right shrink-0" style={{ color: RADAR_GREEN }}>{position.weightPct.toFixed(1)}%</span>
      <button onClick={onRemove} aria-label="remove">
        <Trash2 className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />
      </button>
    </div>
  );
}

function ExposureBars({ rows, label }: { rows: { sector?: string; country?: string; pct_of_verified_total?: number | null; pct_of_asset_class_value?: number | null; value: number }[]; label: string }) {
  const { t } = useTranslation();
  if (!rows.length) return <p className="text-[12px]" style={{ color: "var(--muted)" }}>{t("etf.lab.noDataYet")}</p>;
  const max = Math.max(...rows.map((r) => (r.pct_of_verified_total ?? r.pct_of_asset_class_value ?? 0)));
  return (
    <div className="space-y-2">
      {rows.slice(0, 8).map((r, i) => {
        const pct = r.pct_of_verified_total ?? r.pct_of_asset_class_value ?? 0;
        return (
          <div key={i}>
            <div className="flex items-center justify-between text-[12px] mb-0.5">
              <span style={{ color: "var(--text)" }}>{r.sector ?? r.country}</span>
              <span style={{ color: "var(--sub)" }}>{pct.toFixed(1)}%</span>
            </div>
            <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--raised)" }}>
              <div className="h-full rounded-full" style={{ width: `${max ? (pct / max) * 100 : 0}%`, background: RADAR_GREEN }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function PortfolioLabScreen() {
  const { t } = useTranslation();
  const [portfolios, setPortfolios] = useState<LabPortfolio[]>(() => [createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: 1 }))]);
  const [activeId, setActiveId] = useState<string>(portfolios[0].id);
  const [results, setResults] = useState<Record<string, AnalyzeResult | null>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [compareWithId, setCompareWithId] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const active = portfolios.find((p) => p.id === activeId) ?? portfolios[0];

  function updateActive(updater: (p: LabPortfolio) => LabPortfolio) {
    setPortfolios((prev) => prev.map((p) => (p.id === activeId ? updater(p) : p)));
  }

  // Brief point 8: "modificar ponderaciones y visualizar inmediatamente
  // cómo cambian las exposiciones" — re-analyze automatically, debounced,
  // whenever the active portfolio's basket changes (never on every
  // keystroke of the slider, to avoid a request storm).
  useEffect(() => {
    if (!active || !isReadyToAnalyze(active)) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void analyze(active), 500);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, JSON.stringify(active?.positions)]);

  async function analyze(p: LabPortfolio) {
    setLoadingId(p.id);
    setErrorId(null);
    try {
      const res = await portfolioLabApi.analyze(toAnalyzeRequest(p));
      setResults((prev) => ({ ...prev, [p.id]: res.data }));
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setErrorId(detail || t("etf.lab.analyzeError"));
    } finally {
      setLoadingId((id) => (id === p.id ? null : id));
    }
  }

  function addPortfolio() {
    const fresh = createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: portfolios.length + 1 }));
    setPortfolios((prev) => [...prev, fresh]);
    setActiveId(fresh.id);
  }

  function removePortfolioTab(id: string) {
    setPortfolios((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (next.length === 0) {
        const fresh = createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: 1 }));
        setActiveId(fresh.id);
        return [fresh];
      }
      if (id === activeId) setActiveId(next[0].id);
      return next;
    });
  }

  const result = results[active?.id];
  const compareResult = compareWithId ? results[compareWithId] : null;
  const comparePortfolio = portfolios.find((p) => p.id === compareWithId);

  return (
    <div className="max-w-5xl mx-auto px-4 py-6">
      <Eyebrow color={RADAR_GREEN}>{t("etf.lab.eyebrow")}</Eyebrow>
      <h1 className="text-2xl font-black mb-1" style={{ color: "var(--text)" }}>{t("etf.lab.title")}</h1>
      <p className="text-[13px] mb-6" style={{ color: "var(--sub)" }}>{t("etf.lab.subtitle")}</p>

      {/* Portfolio tabs */}
      <div className="flex items-center gap-2 mb-4 overflow-x-auto">
        {portfolios.map((p) => (
          <button
            key={p.id}
            onClick={() => setActiveId(p.id)}
            className="shrink-0 px-3 py-1.5 rounded-full text-[12px] font-semibold flex items-center gap-1.5"
            style={{
              background: p.id === activeId ? RADAR_GREEN : "var(--raised)",
              color: p.id === activeId ? "#06160c" : "var(--sub)",
            }}
          >
            {p.name}
            {portfolios.length > 1 && (
              <Trash2
                className="w-3 h-3 opacity-70"
                onClick={(e) => { e.stopPropagation(); removePortfolioTab(p.id); }}
              />
            )}
          </button>
        ))}
        <button onClick={addPortfolio} className="shrink-0 p-1.5 rounded-full" style={{ background: "var(--raised)" }} aria-label={t("etf.lab.newPortfolio")}>
          <Plus className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} />
        </button>
      </div>

      <GlowCard tint={RADAR_GREEN} className="mb-6">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.lab.compositionTitle")}</h2>
          <span className="text-[12px]" style={{ color: active.positions.length === 0 || Math.abs(weightSum(active) - 100) <= 0.5 ? "var(--sub)" : "#f87171" }}>
            {t("etf.lab.weightSum", { sum: weightSum(active).toFixed(1) })}
          </span>
        </div>

        {active.positions.length === 0 && (
          <p className="text-[13px] mb-3" style={{ color: "var(--muted)" }}>{t("etf.lab.emptyBasket")}</p>
        )}
        {active.positions.map((pos) => (
          <WeightRow
            key={pos.ticker}
            position={pos}
            onWeightChange={(w) => updateActive((p) => setWeight(p, pos.ticker, w))}
            onRemove={() => updateActive((p) => removePosition(p, pos.ticker))}
          />
        ))}

        <div className="mt-3">
          <AddEtfSearch portfolio={active} onAdd={(ticker) => updateActive((p) => addPosition(p, ticker))} />
        </div>
      </GlowCard>

      {errorId && (
        <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-xl" style={{ background: "rgba(248,113,113,0.1)", border: "1px solid rgba(248,113,113,0.3)" }}>
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: "#f87171" }} />
          <span className="text-[12px]" style={{ color: "#f87171" }}>{errorId}</span>
        </div>
      )}

      {loadingId === active.id && (
        <div className="flex items-center gap-2 mb-4">
          <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: RADAR_GREEN }} />
          <span className="text-[12px]" style={{ color: "var(--sub)" }}>{t("etf.lab.analyzing")}</span>
        </div>
      )}

      {result && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <GlowCard>
              <Eyebrow>{t("etf.lab.weightedCostLabel")}</Eyebrow>
              <p className="text-2xl font-black" style={{ color: "var(--text)" }}>
                {result.weighted_cost.weighted_expense_ratio_pct != null ? `${result.weighted_cost.weighted_expense_ratio_pct.toFixed(2)}%` : "—"}
              </p>
              {!result.weighted_cost.fully_covered && (
                <p className="text-[11px] mt-1" style={{ color: "var(--muted)" }}>
                  {t("etf.lab.costCoverageNote", { tickers: result.weighted_cost.tickers_missing_expense_ratio.join(", ") })}
                </p>
              )}
            </GlowCard>
            <GlowCard>
              <Eyebrow>{t("etf.lab.largestPositionLabel")}</Eyebrow>
              <p className="text-2xl font-black" style={{ color: "var(--text)" }}>
                {result.exposure.concentration.largest_single_position_pct != null ? `${result.exposure.concentration.largest_single_position_pct.toFixed(1)}%` : "—"}
              </p>
            </GlowCard>
          </div>

          <GlowCard>
            <div className="flex items-center gap-2 mb-3"><Layers className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} /><h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.lab.sectorExposureTitle")}</h3></div>
            <ExposureBars rows={result.exposure.sector_exposure.by_sector} label="sector" />
          </GlowCard>

          <GlowCard>
            <div className="flex items-center gap-2 mb-3"><Globe2 className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} /><h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.lab.geoExposureTitle")}</h3></div>
            <ExposureBars rows={result.exposure.geographic_exposure.by_country} label="country" />
          </GlowCard>

          {result.overlap.pairs.length > 0 && (
            <GlowCard>
              <div className="flex items-center gap-2 mb-3"><Scale className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} /><h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.lab.overlapTitle")}</h3></div>
              <div className="space-y-3">
                {result.overlap.pairs.map((pair: AnalyzeResult["overlap"]["pairs"][number], i: number) => (
                  <div key={i} className="text-[12px]" style={{ color: "var(--sub)" }}>
                    <p className="font-semibold mb-0.5" style={{ color: "var(--text)" }}>{pair.ticker_a} ↔ {pair.ticker_b}</p>
                    <p>{t("etf.lab.sectorOverlapLine", { pct: pair.sector_overlap.computable ? pair.sector_overlap.overlap_pct!.toFixed(1) : "—" })}</p>
                    <p>{t("etf.lab.countryOverlapLine", { pct: pair.country_overlap.computable ? pair.country_overlap.overlap_pct!.toFixed(1) : "—" })}</p>
                  </div>
                ))}
              </div>
            </GlowCard>
          )}

          <GlowCard>
            <div className="flex items-center gap-2 mb-3"><TrendingUp className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} /><h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.lab.historicalTitle")}</h3></div>
            {!result.historical.comparable_across_basket && (
              <p className="text-[11px] mb-2" style={{ color: "var(--muted)" }}>{t("etf.lab.historicalNotComparable")}</p>
            )}
            <div className="space-y-2">
              {result.historical.rows.map((row: AnalyzeResult["historical"]["rows"][number]) => (
                <div key={row.ticker} className="flex items-center justify-between text-[12px]">
                  <span style={{ color: "var(--text)" }}>{row.ticker}</span>
                  <span style={{ color: "var(--sub)" }}>
                    {row.available && row.returns?.one_year_pct != null
                      ? t("etf.lab.oneYearReturn", { pct: row.returns.one_year_pct.toFixed(1) })
                      : t("etf.lab.historicalUnavailable")}
                  </span>
                </div>
              ))}
            </div>
          </GlowCard>
        </div>
      )}

      {/* Compare */}
      {portfolios.length > 1 && (
        <div className="mt-8">
          <button onClick={() => setCompareMode((v) => !v)} className="text-[12px] font-semibold mb-3" style={{ color: RADAR_GREEN }}>
            {compareMode ? t("etf.lab.hideCompare") : t("etf.lab.showCompare")}
          </button>
          {compareMode && (
            <GlowCard>
              <h3 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>{t("etf.lab.compareTitle")}</h3>
              <select
                value={compareWithId ?? ""}
                onChange={(e) => { setCompareWithId(e.target.value); const p = portfolios.find((x) => x.id === e.target.value); if (p && isReadyToAnalyze(p) && !results[p.id]) void analyze(p); }}
                className="w-full mb-4 rounded-lg px-3 py-2 text-sm"
                style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
              >
                <option value="">{t("etf.lab.selectPortfolioToCompare")}</option>
                {portfolios.filter((p) => p.id !== activeId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {comparePortfolio && compareResult && result && (
                <div className="grid grid-cols-2 gap-4 text-[12px]">
                  <div>
                    <p className="font-bold mb-1" style={{ color: "var(--text)" }}>{active.name}</p>
                    <p style={{ color: "var(--sub)" }}>{t("etf.lab.weightedCostLabel")}: {result.weighted_cost.weighted_expense_ratio_pct?.toFixed(2) ?? "—"}%</p>
                    <p style={{ color: "var(--sub)" }}>{t("etf.lab.largestPositionLabel")}: {result.exposure.concentration.largest_single_position_pct?.toFixed(1) ?? "—"}%</p>
                  </div>
                  <div>
                    <p className="font-bold mb-1" style={{ color: "var(--text)" }}>{comparePortfolio.name}</p>
                    <p style={{ color: "var(--sub)" }}>{t("etf.lab.weightedCostLabel")}: {compareResult.weighted_cost.weighted_expense_ratio_pct?.toFixed(2) ?? "—"}%</p>
                    <p style={{ color: "var(--sub)" }}>{t("etf.lab.largestPositionLabel")}: {compareResult.exposure.concentration.largest_single_position_pct?.toFixed(1) ?? "—"}%</p>
                  </div>
                </div>
              )}
            </GlowCard>
          )}
        </div>
      )}

      <p className="text-[11px] mt-8" style={{ color: "var(--muted)" }}>{t("etf.lab.disclaimer")}</p>
    </div>
  );
}
