// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership's pure,
// platform-agnostic ticker-set + input-validation logic. Copied verbatim
// between Web and Mobile lib/ trees (same "no dupliques lógica de negocio
// entre plataformas" rule as src/lib/portfolioLab.ts).

export const MIN_OWNERSHIP_TICKERS = 1;
export const MAX_OWNERSHIP_TICKERS = 4;
export const MIN_ANNUAL_RETURN_PCT = -20;
export const MAX_ANNUAL_RETURN_PCT = 30;
export const DEFAULT_ANNUAL_RETURN_PCT = 7;
export const HORIZONS_YEARS = [1, 5, 10, 20, 30] as const;

export function addTicker(tickers: string[], ticker: string): string[] {
  const upper = ticker.trim().toUpperCase();
  if (!upper) return tickers;
  if (tickers.length >= MAX_OWNERSHIP_TICKERS) return tickers;
  if (tickers.includes(upper)) return tickers;
  return [...tickers, upper];
}

export function removeTicker(tickers: string[], ticker: string): string[] {
  return tickers.filter((t) => t !== ticker);
}

export function isReadyToSimulate(tickers: string[], initialCapital: number, monthlyContribution: number): boolean {
  if (tickers.length < MIN_OWNERSHIP_TICKERS) return false;
  return initialCapital > 0 || monthlyContribution > 0;
}

export function clampAnnualReturnPct(value: number): number {
  return Math.max(MIN_ANNUAL_RETURN_PCT, Math.min(MAX_ANNUAL_RETURN_PCT, value));
}
