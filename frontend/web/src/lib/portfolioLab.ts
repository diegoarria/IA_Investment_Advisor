// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab's pure, platform-agnostic
// basket logic. Kept out of any component so Web and Mobile share the
// exact same rules instead of two slightly different reimplementations
// (Diego's explicit instruction: "no dupliques lógica de negocio entre
// plataformas" — this file is copied verbatim between both lib/ trees).
//
// Hypothetical portfolios live ONLY in the caller's own state — nothing
// here persists anything. See the Fase 2B report for why (no new
// Supabase table / migration was authorized for this stage).

export const MAX_LAB_POSITIONS = 10;
export const MIN_LAB_POSITIONS = 1;

export type LabPosition = { ticker: string; weightPct: number };
export type LabPortfolio = { id: string; name: string; positions: LabPosition[] };

let _idCounter = 0;
function nextId(): string {
  _idCounter += 1;
  return `lab-${Date.now()}-${_idCounter}`;
}

export function createEmptyPortfolio(name: string): LabPortfolio {
  return { id: nextId(), name, positions: [] };
}

export function canAddPosition(portfolio: LabPortfolio, ticker: string): boolean {
  const upper = ticker.trim().toUpperCase();
  if (!upper) return false;
  if (portfolio.positions.length >= MAX_LAB_POSITIONS) return false;
  return !portfolio.positions.some((p) => p.ticker === upper);
}

/** Adds a ticker at an even split with every existing position — never
 * silently leaves weights NOT summing to 100, which is what the backend
 * would reject outright (see validate_lab_positions's weights_must_sum_to_100). */
export function addPosition(portfolio: LabPortfolio, ticker: string): LabPortfolio {
  const upper = ticker.trim().toUpperCase();
  if (!canAddPosition(portfolio, upper)) return portfolio;
  const n = portfolio.positions.length + 1;
  const evenWeight = Math.round((100 / n) * 10) / 10;
  const positions = portfolio.positions.map((p) => ({ ticker: p.ticker, weightPct: evenWeight }));
  positions.push({ ticker: upper, weightPct: evenWeight });
  return { ...portfolio, positions: _fixRoundingDrift(positions) };
}

export function removePosition(portfolio: LabPortfolio, ticker: string): LabPortfolio {
  const remaining = portfolio.positions.filter((p) => p.ticker !== ticker);
  if (remaining.length === 0) return { ...portfolio, positions: [] };
  const total = remaining.reduce((sum, p) => sum + p.weightPct, 0);
  if (total <= 0) {
    const even = Math.round((100 / remaining.length) * 10) / 10;
    return { ...portfolio, positions: _fixRoundingDrift(remaining.map((p) => ({ ...p, weightPct: even }))) };
  }
  const rescaled = remaining.map((p) => ({ ticker: p.ticker, weightPct: Math.round((p.weightPct / total) * 100 * 10) / 10 }));
  return { ...portfolio, positions: _fixRoundingDrift(rescaled) };
}

/** Moving ONE position's weight slider proportionally rescales every
 * OTHER position so the basket always sums to exactly 100 — "modificar
 * ponderaciones y visualizar inmediatamente cómo cambian las
 * exposiciones" (brief point 8). Never touches the edited position's own
 * value beyond clamping it to [0, 100]. */
export function setWeight(portfolio: LabPortfolio, ticker: string, newWeightPct: number): LabPortfolio {
  const clamped = Math.max(0, Math.min(100, newWeightPct));
  const others = portfolio.positions.filter((p) => p.ticker !== ticker);
  const othersTotalBefore = others.reduce((sum, p) => sum + p.weightPct, 0);
  const remainingBudget = 100 - clamped;

  let rescaledOthers: LabPosition[];
  if (others.length === 0) {
    rescaledOthers = [];
  } else if (othersTotalBefore <= 0) {
    const even = Math.round((remainingBudget / others.length) * 10) / 10;
    rescaledOthers = others.map((p) => ({ ticker: p.ticker, weightPct: even }));
  } else {
    rescaledOthers = others.map((p) => ({ ticker: p.ticker, weightPct: Math.round((p.weightPct / othersTotalBefore) * remainingBudget * 10) / 10 }));
  }

  const positions = portfolio.positions.map((p) => (p.ticker === ticker ? { ticker, weightPct: Math.round(clamped * 10) / 10 } : rescaledOthers.find((o) => o.ticker === p.ticker)!));
  return { ...portfolio, positions: _fixRoundingDrift(positions) };
}

/** Rounding every weight to 1 decimal independently can leave the sum at
 * 99.9 or 100.1 — nudges the LARGEST position by the residual so the
 * basket always sums to exactly 100.0 before it's ever sent to the
 * backend (which enforces this itself anyway, but a request that's
 * already consistent never risks hitting weights_must_sum_to_100 purely
 * from float/rounding noise). */
function _fixRoundingDrift(positions: LabPosition[]): LabPosition[] {
  if (positions.length === 0) return positions;
  const sum = positions.reduce((s, p) => s + p.weightPct, 0);
  const drift = Math.round((100 - sum) * 10) / 10;
  if (drift === 0) return positions;
  let largestIdx = 0;
  for (let i = 1; i < positions.length; i++) if (positions[i].weightPct > positions[largestIdx].weightPct) largestIdx = i;
  const fixed = positions.map((p, i) => (i === largestIdx ? { ...p, weightPct: Math.round((p.weightPct + drift) * 10) / 10 } : p));
  return fixed;
}

export function weightSum(portfolio: LabPortfolio): number {
  return Math.round(portfolio.positions.reduce((s, p) => s + p.weightPct, 0) * 10) / 10;
}

export function isReadyToAnalyze(portfolio: LabPortfolio): boolean {
  return portfolio.positions.length >= MIN_LAB_POSITIONS && Math.abs(weightSum(portfolio) - 100) <= 0.5;
}

export function toAnalyzeRequest(portfolio: LabPortfolio): { ticker: string; weight_pct: number }[] {
  return portfolio.positions.map((p) => ({ ticker: p.ticker, weight_pct: p.weightPct }));
}
