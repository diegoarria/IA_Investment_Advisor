"use client";

// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership.
//
// A deterministic cost-impact simulator — expense ratio compounded over
// time, never tracking error/spread/liquidity (no reliable data source
// for those exists yet, per the Fase 1 audit). The hypothetical annual
// return is always the USER's own assumption, never a Nuvos prediction —
// echoed back verbatim from the backend and labeled as such everywhere
// it appears.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search, Loader2, AlertTriangle, Trash2, Wallet } from "lucide-react";
import { GlowCard, Eyebrow, RADAR_GREEN } from "@/components/subvaluadas/radarUi";
import StockAvatar from "@/components/StockAvatar";
import { etfApi, etfTotalOwnershipApi } from "@/lib/api";
import {
  addTicker, clampAnnualReturnPct, isReadyToSimulate, removeTicker,
  DEFAULT_ANNUAL_RETURN_PCT, MAX_OWNERSHIP_TICKERS, HORIZONS_YEARS,
} from "@/lib/totalOwnership";

type SimulateResult = Awaited<ReturnType<typeof etfTotalOwnershipApi.simulate>>["data"];
type SearchResult = { symbol: string; name: string };

const DEBOUNCE_MS = 350;
const TICKER_COLORS = [RADAR_GREEN, "#60a5fa", "#f59e0b", "#f472b6"];

function fmtMoney(n: number): string {
  return n.toLocaleString("es-MX", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function AddEtfSearch({ tickers, onAdd }: { tickers: string[]; onAdd: (ticker: string) => void }) {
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

  if (tickers.length >= MAX_OWNERSHIP_TICKERS) {
    return <p className="text-[12px]" style={{ color: "var(--muted)" }}>{t("etf.ownership.maxTickersReached", { max: MAX_OWNERSHIP_TICKERS })}</p>;
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("etf.ownership.addEtfPlaceholder")}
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
              disabled={tickers.includes(r.symbol.toUpperCase())}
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

export default function TotalOwnershipScreen() {
  const { t } = useTranslation();
  const [tickers, setTickers] = useState<string[]>([]);
  const [initialCapital, setInitialCapital] = useState(10000);
  const [monthlyContribution, setMonthlyContribution] = useState(0);
  const [annualReturnPct, setAnnualReturnPct] = useState(DEFAULT_ANNUAL_RETURN_PCT);
  const [horizonYears, setHorizonYears] = useState<number>(10);
  const [result, setResult] = useState<SimulateResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isReadyToSimulate(tickers, initialCapital, monthlyContribution)) { setResult(null); return; }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void simulate(), 500);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickers.join(","), initialCapital, monthlyContribution, annualReturnPct]);

  async function simulate() {
    setLoading(true);
    setError(null);
    try {
      const res = await etfTotalOwnershipApi.simulate(tickers, initialCapital, monthlyContribution, annualReturnPct);
      setResult(res.data);
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setError(detail || t("etf.ownership.simulateError"));
    } finally {
      setLoading(false);
    }
  }

  type TickerRow = SimulateResult["tickers"][number];
  type DisplayRow = TickerRow & { color: string; horizon: TickerRow["horizons"][number] | undefined };
  const rows: DisplayRow[] = result
    ? result.tickers.map((row: TickerRow, i: number) => ({
        ...row,
        color: TICKER_COLORS[i % TICKER_COLORS.length],
        horizon: row.horizons.find((h: { years: number }) => h.years === horizonYears),
      }))
    : [];
  const maxFinalValue = Math.max(1, ...rows.map((r: DisplayRow) => r.horizon?.final_value_with_fee ?? 0));

  return (
    <div className="max-w-5xl mx-auto px-4 py-6">
      <Eyebrow color={RADAR_GREEN}>{t("etf.ownership.eyebrow")}</Eyebrow>
      <h1 className="text-2xl font-black mb-1" style={{ color: "var(--text)" }}>{t("etf.ownership.title")}</h1>
      <p className="text-[13px] mb-6" style={{ color: "var(--sub)" }}>{t("etf.ownership.subtitle")}</p>

      <GlowCard tint={RADAR_GREEN} className="mb-6">
        <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>{t("etf.ownership.etfsTitle")}</h2>
        <div className="flex flex-wrap gap-2 mb-3">
          {tickers.map((ticker, i) => (
            <div key={ticker} className="flex items-center gap-2 rounded-full pl-1 pr-3 py-1" style={{ background: "var(--raised)", border: `1px solid ${TICKER_COLORS[i % TICKER_COLORS.length]}66` }}>
              <StockAvatar ticker={ticker} px={20} />
              <span className="text-[12px] font-bold" style={{ color: "var(--text)" }}>{ticker}</span>
              <button onClick={() => setTickers((prev) => removeTicker(prev, ticker))} aria-label="remove">
                <Trash2 className="w-3 h-3" style={{ color: "var(--muted)" }} />
              </button>
            </div>
          ))}
        </div>
        <AddEtfSearch tickers={tickers} onAdd={(ticker) => setTickers((prev) => addTicker(prev, ticker))} />
      </GlowCard>

      <GlowCard className="mb-6">
        <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>{t("etf.ownership.assumptionsTitle")}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="block">
            <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>{t("etf.ownership.initialCapitalLabel")}</span>
            <input
              type="number" min={0} value={initialCapital}
              onChange={(e) => setInitialCapital(Math.max(0, Number(e.target.value) || 0))}
              className="w-full mt-1 rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>{t("etf.ownership.monthlyContributionLabel")}</span>
            <input
              type="number" min={0} value={monthlyContribution}
              onChange={(e) => setMonthlyContribution(Math.max(0, Number(e.target.value) || 0))}
              className="w-full mt-1 rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>{t("etf.ownership.annualReturnLabel")}</span>
            <input
              type="number" step={0.5} value={annualReturnPct}
              onChange={(e) => setAnnualReturnPct(clampAnnualReturnPct(Number(e.target.value) || 0))}
              className="w-full mt-1 rounded-lg px-3 py-2 text-sm"
              style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
            />
          </label>
        </div>
        <p className="text-[11px] mt-3" style={{ color: "var(--muted)" }}>{t("etf.ownership.returnDisclaimer")}</p>
      </GlowCard>

      {error && (
        <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-xl" style={{ background: "rgba(248,113,113,0.1)", border: "1px solid rgba(248,113,113,0.3)" }}>
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: "#f87171" }} />
          <span className="text-[12px]" style={{ color: "#f87171" }}>{error}</span>
        </div>
      )}

      {loading && (
        <div className="flex items-center gap-2 mb-4">
          <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: RADAR_GREEN }} />
          <span className="text-[12px]" style={{ color: "var(--sub)" }}>{t("etf.ownership.simulating")}</span>
        </div>
      )}

      {result && (
        <>
          <div className="flex items-center gap-2 mb-4">
            {HORIZONS_YEARS.map((y) => (
              <button
                key={y}
                onClick={() => setHorizonYears(y)}
                className="px-3 py-1.5 rounded-full text-[12px] font-semibold"
                style={{ background: y === horizonYears ? RADAR_GREEN : "var(--raised)", color: y === horizonYears ? "#06160c" : "var(--sub)" }}
              >
                {t("etf.ownership.yearsLabel", { n: y })}
              </button>
            ))}
          </div>

          <GlowCard className="mb-6">
            <div className="flex items-center gap-2 mb-4"><Wallet className="w-3.5 h-3.5" style={{ color: RADAR_GREEN }} /><h3 className="text-sm font-bold" style={{ color: "var(--text)" }}>{t("etf.ownership.impactTitle", { n: horizonYears })}</h3></div>
            <div className="space-y-4">
              {rows.map((row) => (
                <div key={row.ticker}>
                  <div className="flex items-center justify-between text-[12px] mb-1">
                    <span className="font-bold flex items-center gap-2" style={{ color: "var(--text)" }}>
                      <StockAvatar ticker={row.ticker} px={18} />
                      {row.ticker} {row.available && <span style={{ color: "var(--sub)" }}>· {t("etf.ownership.expenseRatioInline", { pct: row.expense_ratio_pct.toFixed(2) })}</span>}
                    </span>
                    {row.horizon && <span style={{ color: "var(--sub)" }}>{fmtMoney(row.horizon.final_value_with_fee)}</span>}
                  </div>
                  {!row.available ? (
                    <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("etf.ownership.expenseRatioUnavailable")}</p>
                  ) : row.horizon && (
                    <>
                      <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--raised)" }}>
                        <div className="h-full rounded-full" style={{ width: `${(row.horizon.final_value_with_fee / maxFinalValue) * 100}%`, background: row.color }} />
                      </div>
                      <p className="text-[11px] mt-1" style={{ color: "var(--muted)" }}>
                        {t("etf.ownership.costImpactLine", { impact: fmtMoney(row.horizon.cost_impact), pct: row.horizon.cost_impact_pct_of_zero_fee?.toFixed(1) ?? "—" })}
                      </p>
                    </>
                  )}
                </div>
              ))}
            </div>
          </GlowCard>

          <GlowCard>
            <h3 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>{t("etf.ownership.tableTitle")}</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead>
                  <tr style={{ color: "var(--muted)" }}>
                    <th className="text-left pb-2">{t("etf.ownership.colEtf")}</th>
                    {HORIZONS_YEARS.map((y) => <th key={y} className="text-right pb-2">{t("etf.ownership.yearsShort", { n: y })}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.ticker} style={{ borderTop: "1px solid var(--border)" }}>
                      <td className="py-2 font-bold" style={{ color: "var(--text)" }}>{row.ticker}</td>
                      {HORIZONS_YEARS.map((y) => {
                        const h = row.horizons.find((x: { years: number }) => x.years === y);
                        return <td key={y} className="text-right py-2" style={{ color: "var(--sub)" }}>{h ? fmtMoney(h.cost_impact) : "—"}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] mt-3" style={{ color: "var(--muted)" }}>{t("etf.ownership.tableNote")}</p>
          </GlowCard>

          <p className="text-[11px] mt-4" style={{ color: "var(--muted)" }}>{result.assumptions.methodology_es}</p>
        </>
      )}

      <p className="text-[11px] mt-8" style={{ color: "var(--muted)" }}>{t("etf.ownership.disclaimer")}</p>
    </div>
  );
}
