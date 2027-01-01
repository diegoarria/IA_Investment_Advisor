import axios from "axios";
import * as SecureStore from "expo-secure-store";
import { router } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { qualitativeContentTickerForFetch } from "./qualitativeContentPath";
import { clearAllCachedDiagnostics } from "./radarDiagnosticCache";
import type { RadarDirectoryEntry } from "./radarDirectoryChips";
import type { QuoteDetail } from "./quoteDetailsFormat";


export const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL || "https://iainvestmentadvisor-production.up.railway.app";

// A request with no timeout hangs forever on a dead/unreachable connection
// — surfaced 2026-09-15 by UpsellModal's dismiss call leaving its paywall
// stuck open with no way to close. Individual slow endpoints already pass
// their own longer `timeout` per-call; this is just the floor everyone
// else gets for free.
const api = axios.create({ baseURL: BASE_URL, timeout: 20000 });

api.interceptors.request.use(async (config) => {
  try {
    const token = await SecureStore.getItemAsync("access_token");
    if (token) config.headers.Authorization = `Bearer ${token}`;
  } catch {}
  return config;
});

// Auto-refresh on 401
let isRefreshing = false;
let failedQueue: Array<{ resolve: (t: string) => void; reject: (e: unknown) => void }> = [];

const flushQueue = (error: unknown, token: string | null = null) => {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve(token!)));
  failedQueue = [];
};

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;

    const status = error.response?.status;
    if (status !== 401 || original._retry) return Promise.reject(error);

    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      }).then((token) => {
        original.headers.Authorization = `Bearer ${token}`;
        return api(original);
      });
    }

    original._retry = true;
    isRefreshing = true;

    const statusOf = (e: unknown) => (e as { response?: { status?: number } })?.response?.status;
    const refreshWith = async (refreshToken: string) => {
      const res = await axios.post(`${BASE_URL}/api/auth/refresh`, { refresh_token: refreshToken }, { timeout: 20000 });
      const { access_token, refresh_token: newRefresh } = res.data;
      // Saved before anything else: the old refresh token is already used
      // up on the server, so losing the new one would end the session.
      await SecureStore.setItemAsync("access_token", access_token);
      if (newRefresh) await SecureStore.setItemAsync("refresh_token", newRefresh);
      return access_token as string;
    };
    try {
      const refreshToken = await SecureStore.getItemAsync("refresh_token");
      if (!refreshToken) {
        isRefreshing = false;
        flushQueue(error);
        return Promise.reject(error);
      }
      let access_token: string;
      try {
        access_token = await refreshWith(refreshToken);
      } catch (firstErr) {
        // A token saved by another code path (login, a parallel refresh)
        // while this one was in flight: try that one before giving up.
        const latest = await SecureStore.getItemAsync("refresh_token");
        if ((statusOf(firstErr) === 401 || statusOf(firstErr) === 403) && latest && latest !== refreshToken) {
          access_token = await refreshWith(latest);
        } else {
          throw firstErr;
        }
      }
      api.defaults.headers.common["Authorization"] = `Bearer ${access_token}`;
      original.headers.Authorization = `Bearer ${access_token}`;
      flushQueue(null, access_token);
      return api(original);
    } catch (refreshErr) {
      flushQueue(refreshErr);
      // Diego, 2026-10-02: "deja la sesión iniciada siempre". This used to
      // wipe the tokens and jump to the login screen on ANY refresh failure
      // — opening the app on a weak connection, a server restart or a
      // Supabase hiccup logged people out. Only an explicit rejection from
      // the server (401/403) ends the session now; anything else keeps the
      // tokens so the next request simply tries again.
      const st = statusOf(refreshErr);
      if (st === 401 || st === 403) {
        await SecureStore.deleteItemAsync("access_token").catch(() => {});
        await SecureStore.deleteItemAsync("refresh_token").catch(() => {});
        router.replace("/");
      }
      return Promise.reject(refreshErr);
    } finally {
      isRefreshing = false;
    }
  }
);

export const authApi = {
  login: (email: string, password: string) =>
    api.post("/api/auth/login", { email, password }),
  register: (email: string, password: string) =>
    api.post("/api/auth/register", { email, password }),
  deleteAccount: () =>
    api.delete("/api/auth/account"),
  forgotPassword: (email: string) =>
    api.post("/api/auth/forgot-password", { email }),
  // SMS recovery (forgot-password-sms) is intentionally not exposed here —
  // Twilio isn't provisioned, so it would silently fail. Email-only for now.
  resetPassword: (email: string, code: string, new_password: string) =>
    api.post("/api/auth/reset-password", { email, code, new_password }),
};

export const profileApi = {
  get: () => api.get("/api/profile"),
  create: (data: Record<string, unknown>) => api.post("/api/profile", data),
  update: (data: Record<string, unknown>) => api.put("/api/profile", data),
  uploadAvatar: (imageBase64: string) =>
    api.post("/api/profile/avatar", { image_base64: imageBase64 }),
  deleteAvatar: () => api.delete("/api/profile/avatar"),
  markWelcomeCardSeen: () => api.post("/api/profile/welcome-card-seen"),
  markPhonePromptSeen: () => api.post("/api/profile/phone-prompt-seen"),
  // 8-step onboarding redesign (2027-01): the ONLY call that starts the
  // 30-day Premium trial — see backend/app/api/routes/profile.py's
  // complete_onboarding. Called once, from step 08's "Comenzar a
  // explorar Nuvos" — never earlier. Idempotent server-side.
  completeOnboarding: () => api.post("/api/profile/complete-onboarding"),
};

// Diego, 2026-09-29: "Arthur SIEMPRE tiene que contestar". A dropped
// connection, a timeout, a 5xx or a backend redeploy swap used to surface
// as "No se pudo conectar" on the very first screen ad traffic lands on.
// Retries those automatically (the user just keeps seeing Arthur typing);
// 4xx (429 limits, 401) are real answers and pass straight through.
const MOBILE_CHAT_GUEST_ID = `m-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

async function postChatWithRetry(url: string, payload: unknown, config?: Record<string, unknown>) {
  const delays = [1200, 2500, 4500, 7000];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await api.post(url, payload, { timeout: 90000, ...(config ?? {}) });
    } catch (err: unknown) {
      lastErr = err;
      const status = (err as { response?: { status?: number } })?.response?.status;
      const retryable = status === undefined || status === 408 || status >= 500;
      if (!retryable || attempt === delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  throw lastErr;
}

// Diego, 2026-12-09: "Distribución" y "Antes de invertir" tienen que abrir
// SIEMPRE — mismo contrato de retry que web's getWithRetry/postWithRetry
// (frontend/web/src/lib/api.ts), que mobile no tenía para estas llamadas
// de solo lectura: un timeout, 5xx o blip de red que web ya tolera no debe
// convertirse en pantalla de error aquí.
async function getWithRetry<T = any>(url: string, config?: Record<string, unknown>) {
  const delays = [1000, 2000, 4000];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await api.get<T>(url, config);
    } catch (err: unknown) {
      lastErr = err;
      const status = (err as { response?: { status?: number } })?.response?.status;
      const retryable = status === undefined || status === 408 || status >= 500;
      if (!retryable || attempt === delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  throw lastErr;
}

async function postWithRetry<T = any>(url: string, payload: unknown, config?: Record<string, unknown>) {
  const delays = [1000, 2000, 4000];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await api.post<T>(url, payload, config);
    } catch (err: unknown) {
      lastErr = err;
      const status = (err as { response?: { status?: number } })?.response?.status;
      const retryable = status === undefined || status === 408 || status >= 500;
      if (!retryable || attempt === delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
  }
  throw lastErr;
}

export const chatApi = {
  getHistory: (since?: string) => api.get("/api/chat/history", since ? { params: { since } } : undefined),
  deleteHistory: (sessionId: string) => api.delete(`/api/chat/history/${encodeURIComponent(sessionId)}`),
  saveMessage: (role: string, content: string, sessionId?: string | null) =>
    api.post("/api/chat/save-message", { role, content, session_id: sessionId }),
  transcribe: (audioUri: string) => {
    const formData = new FormData();
    formData.append("audio", { uri: audioUri, name: "recording.m4a", type: "audio/m4a" } as unknown as Blob);
    return api.post("/api/chat/transcribe", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
  speak: (text: string) => api.post("/api/chat/speak", { text }),
  // Arthur proactivo — conversations Arthur starts on his own.
  proactivePending: () => api.get("/api/chat/proactive/pending"),
  proactiveActions: (sessionId: string) => api.get("/api/chat/proactive/actions", { params: { session_id: sessionId } }),
  proactiveOpened: (body: { thread_id?: string | null; session_id?: string | null }) => api.post("/api/chat/proactive/opened", body),
  stream: async (
    message: string,
    history: Array<{ role: string; content: string }>,
    onChunk: (chunk: string) => void,
    onDone: () => void,
    onAssessment?: (a: { s: number; p: string; sig: string[]; conf: string }) => void,
    onTickers?: (tickers: string[]) => void,
    mentor?: string | null,
    cancelSignal?: { cancelled: boolean },
    imageData?: string | null,
    imageType?: string | null,
    images?: Array<{ data: string; type: string }> | null,
    notificationContext?: string | null,
    onActions?: (actions: Array<{ type: string; label: string; data: Record<string, unknown> }>) => void,
    sessionId?: string | null,
  ) => {
    const payload = {
      message,
      conversation_history: history,
      mentor: mentor ?? null,
      image_data: imageData ?? null,
      image_type: imageType ?? null,
      images: images ?? [],
      notification_context: notificationContext ?? null,
      // Lets the backend persist the assistant's reply itself right after
      // generating it, instead of depending on this screen/app surviving
      // long enough to come back and call saveMessage() afterwards.
      session_id: sessionId ?? null,
    };
    let res;
    try {
      res = await postChatWithRetry("/api/chat/message", payload);
    } catch (err: unknown) {
      // Diego, 2026-09-29: Arthur must always answer. An expired session
      // (401/403) or the full pipeline being down even after retries falls
      // back to the lighter no-auth route before ever showing an error.
      // 429 (message limits) is a real answer and stays as-is.
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 429) throw err;
      res = await postChatWithRetry("/api/chat/message/public", payload, { params: { guest_id: MOBILE_CHAT_GUEST_ID } });
    }
    const reply: string = res.data.reply ?? "";
    const assessment = res.data.risk_assessment ?? null;
    const tickers: string[] = res.data.tickers ?? [];
    const actions = res.data.actions ?? null;
    const words = reply.split(" ");
    for (let i = 0; i < words.length; i++) {
      if (cancelSignal?.cancelled) break;
      onChunk((i === 0 ? "" : " ") + words[i]);
      await new Promise((r) => setTimeout(r, 8));
    }
    if (!cancelSignal?.cancelled) {
      if (assessment && onAssessment) onAssessment(assessment);
      if (tickers.length > 0 && onTickers) onTickers(tickers);
      if (actions && onActions) onActions(actions);
    }
    onDone();
  },
};

// Importación automática por correo — see backend app/services/inbound_import.py.
export const importsApi = {
  getEmailAlias: () => api.get<{ address: string }>("/api/imports/email-alias"),
  apply: (importId: string, portfolioId?: string | null) =>
    api.post(`/api/imports/${encodeURIComponent(importId)}/apply`, { portfolio_id: portfolioId ?? null }),
  dismiss: (importId: string) => api.post(`/api/imports/${encodeURIComponent(importId)}/dismiss`),
  shared: (files: Array<{ filename: string; content_type: string; content: string }>) =>
    api.post("/api/imports/shared", { files }, { timeout: 120000 }),
};

export const marketApi = {
  getSummary: () => api.get("/api/market/summary"),
  analyzePortfolio: (positions: Array<{ ticker: string; shares: number; avg_price: number; name?: string; current_price?: number }>) =>
    api.post("/api/simulate/analyze-portfolio", { positions }),
  getPrices: (symbols: string[]) => api.post("/api/market/prices", { symbols }),
  searchTickers: (q: string) => getWithRetry("/api/market/search", { params: { q } }),
  // Nuvos Radar Mobile — search/filter screen parity fix (2026-12-29):
  // mirrors Web's market.radarDirectory() exactly, same real endpoint
  // (radar_directory_service.py), same RadarDirectoryEntry[] payload.
  radarDirectory: () => getWithRetry<{ results: RadarDirectoryEntry[] }>("/api/market/radar-directory"),
  // Paridad Web (lib/api.ts's market.getQuoteDetails): volumen, market cap,
  // P/E, fecha de earnings y rango 52 semanas — el mismo snapshot cacheado
  // (TTL en backend, no WebSocket) que Web usa en AdvancedStockTable.
  // Watchlist/Portafolio en mobile no tenían ni este endpoint ni estos
  // campos en ningún lado, ni siquiera en la ficha individual del stock.
  getQuoteDetails: (symbols: string[]) =>
    api.get<Record<string, QuoteDetail>>("/api/market/quote-details", { params: { symbols: symbols.join(",") } }),
  analyzeScreenshot: (base64: string, mimeType: string) =>
    api.post("/api/market/portfolio/from-screenshot", { image: base64, type: mimeType }),
  getIndices: () => api.get("/api/market/indices"),
  getIndexNews: (symbol: string) => api.get("/api/market/index-news", { params: { symbol } }),
  getChart: (ticker: string, period = "1y") =>
    api.get(`/api/market/chart/${encodeURIComponent(ticker)}`, { params: { period } }),
  screener: (sector: string | null, query: string) =>
    api.post("/api/market/screener", { sector, query }),
  alertContext: (ticker: string, change_pct: number) =>
    api.post("/api/market/screener/alert-context", { ticker, change_pct }),
  getNews: (symbols: string[]) =>
    api.get("/api/market/news", { params: { symbols: symbols.join(",") } }),
  summarizeNews: (title: string, url: string) =>
    api.post("/api/market/summarize-news", { title, url }),
  getPortfolioReturns: (
    positions: { ticker: string; shares: number; purchase_date?: string | null; avg_price?: number | null }[],
    closedPositions?: { ticker: string; shares: number; avg_price: number; close_price: number; purchase_date?: string | null; close_date?: string | null }[],
    inceptionDate?: string | null
  ) =>
    api.post("/api/market/portfolio-returns", { positions, closed_positions: closedPositions ?? [], inception_date: inceptionDate ?? null }),
  getPortfolioChart: (positions: { ticker: string; shares: number; purchase_date?: string | null; avg_price?: number | null }[], period: string) =>
    api.post("/api/market/portfolio-chart", { positions, period }),
  getSectors: (tickers: string[]) =>
    api.post("/api/market/sectors", { tickers }),
  getHistoricalBacktest: (positions: { ticker: string; shares: number; avg_price: number }[]) =>
    api.post("/api/market/portfolio/historical-backtest", { positions }),
  getStockDetail: (symbol: string, includeScore = false) =>
    api.get(`/api/market/stock-detail/${encodeURIComponent(symbol)}`, {
      params: includeScore ? { include_score: true } : undefined,
    }),
  getStockScore: (symbol: string) =>
    api.get(`/api/market/stock-score/${encodeURIComponent(symbol)}`),
  getIncomeAnalysis: (symbol: string) =>
    api.get(`/api/market/stock-income-analysis/${encodeURIComponent(symbol)}`),
  getPeers: (symbol: string) =>
    api.get(`/api/market/peers/${encodeURIComponent(symbol)}`),
  getFxRate: (to: string) =>
    api.get("/api/market/fx-rate", { params: { to } }),
  getFinancials: (symbol: string, limit = 5) =>
    api.get(`/api/stocks/${encodeURIComponent(symbol)}/financials`, { params: { limit } }),
};

export const explainApi = {
  explain: (screen: string, context: Record<string, unknown>, lang?: string, textOnly?: boolean) =>
    api.post("/api/explain", { screen, context, lang, text_only: textOnly }, { timeout: 25000 }),
};

export const wrappedApi = {
  notifyMe: () => api.post("/api/wrapped/notify-me"),
  getNotifyStatus: () => api.get("/api/wrapped/notify-me"),
};

export const notificationsApi = {
  getAll: () => api.get("/api/notifications"),
  markRead: (id: string) => api.post(`/api/notifications/${id}/read`),
  markAllRead: () => api.post("/api/notifications/mark-all-read"),
  getMorningBrief: () => api.get("/api/notifications/morning-brief"),
};

export interface UsageSummary {
  period: string;
  month_cost_usd: number;
  included_usd: number;
  pct_used: number;
  reached_included: boolean;
  opted_in: boolean;
  declined: boolean;
  decided: boolean;
  cap_blocks: number;
  blocks_used: number;
  block_price: number;
  currency: "usd" | "mxn";
  extra_charge: number;
  can_opt_in: boolean;
  mode: "included" | "overage" | "economy";
  resets_at: string;
}

export const billingApi = {
  // Uso extra (usage-based overage) — see backend app/services/usage_overage.py.
  getUsage: () => api.get<UsageSummary>("/api/billing/usage"),
  setOverage: (enabled: boolean, capBlocks?: number) =>
    api.post<UsageSummary>("/api/billing/usage/overage", { enabled, cap_blocks: capBlocks ?? null }),
  createCheckout: (plan: "monthly" | "yearly" = "monthly") =>
    api.post<{ url: string }>("/api/billing/create-checkout", { plan }),
  // Safety net for a missed webhook after the in-app browser checkout closes — asks
  // Stripe directly whether this user now has an active subscription.
  syncSubscription: () => api.post<{ premium: boolean }>("/api/billing/sync-subscription"),
  getStatus: () => api.get("/api/billing/status"),
  getPricing: () => api.get("/api/billing/pricing"),
  brokerCallCheckout: () => api.post("/api/billing/broker-call-checkout"),
  brokerOfferSeen: () => api.post("/api/billing/broker-offer-seen"),
  duoSetup: (secondary_email: string) => api.post("/api/billing/duo-setup", { secondary_email }),
  getDuoPartner: () => api.get("/api/billing/duo-partner"),
  getDuoInvite: () => api.get("/api/billing/duo-invite"),
  acceptDuoInvite: () => api.post("/api/billing/duo-accept"),
  declineDuoInvite: () => api.post("/api/billing/duo-decline"),
};

export const upsellsApi = {
  checkout: (offer: string, variant: string, trigger_source: string, extra?: Record<string, unknown>) =>
    api.post<{ url?: string; error?: string }>("/api/upsells/checkout", { offer, variant, trigger_source, ...extra }),
};

export const learnApi = {
  getScenario: (difficulty: string) => api.post("/api/learn/scenario", { difficulty }),
  submitScenarioResult: (scenarioId: string, choice: string, difficulty: string) =>
    api.post("/api/learn/scenario/result", { scenario_id: scenarioId, choice, difficulty }),
  syncStreak: (streak: number, lastLearnDate: string, completedTopicIds?: string[]) =>
    api.post("/api/learn/streak/sync", { streak, last_learn_date: lastLearnDate, completed_topic_ids: completedTopicIds }),
  claimMilestone: (days: number) =>
    api.post("/api/learn/streak/milestone-claim", { days }),
  getHallOfFame: () => api.get("/api/learn/hall-of-fame"),
};

export const insightsApi = {
  get: () => api.get("/api/profile/insights"),
};

export const mentorLetterApi = {
  get: () => api.get("/api/profile/mentor-letter"),
};

export const syncApi = {
  // Single call to restore everything after login
  getAll: () => api.get("/api/sync/all"),
  pushChecklistDone: () => api.post("/api/sync/checklist-done"),
  // Individual push endpoints (fire-and-forget)
  pushPortfolio: (
    positions: unknown[],
    currency?: string,
    portfolioId?: string,
    portfolioName?: string,
    closedPositions?: unknown[],
    inceptionDate?: string | null,
  ) =>
    api.post("/api/sync/portfolio", {
      positions,
      currency,
      closed_positions: closedPositions ?? [],
      inception_date: inceptionDate ?? null,
      ...(portfolioId ? { portfolio_id: portfolioId, portfolio_name: portfolioName ?? "Mi portafolio" } : {}),
    }),
  getAllPortfolios: () => api.get("/api/sync/portfolios"),
  createPortfolio: (name: string) => api.post("/api/sync/portfolios", { name }),
  renamePortfolio: (portfolioId: string, name: string) => api.put(`/api/sync/portfolios/${portfolioId}`, { name }),
  deletePortfolio: (portfolioId: string) => api.delete(`/api/sync/portfolios/${portfolioId}`),
  pushPaper: (state: { cash: number; positions: unknown[]; trades: unknown[]; freeTradeMonth: string | null; freeTradeCount: number }) =>
    api.post("/api/sync/paper", state),
  pushMaturity: (score: number, history: unknown[]) =>
    api.post("/api/sync/maturity", { score, history }),
  startTrial: () =>
    api.post("/api/sync/trial/start"),
  getTrialStatus: () =>
    api.get("/api/sync/trial/status"),
  // Nav/tab order sync
  pushNavOrder: (order: string[]) =>
    api.post("/api/sync/nav-order", { order }),
  getNavOrder: () =>
    api.get("/api/sync/nav-order"),
  // Theme sync
  pushTheme: (theme: "dark" | "light") =>
    api.post("/api/sync/theme", { theme }),
  getTheme: () =>
    api.get("/api/sync/theme"),
  // Language sync
  pushLanguage: (language: "es" | "en") =>
    api.post("/api/sync/language", { language }),
  getLanguage: () =>
    api.get("/api/sync/language"),
  // Watchlist view mode sync
  pushWatchlistViewMode: (mode: "basic" | "advanced") =>
    api.post("/api/sync/watchlist-view-mode", { mode }),
};

export const referralApi = {
  getCode:       () => api.get("/api/referral/code"),
  getStats:      () => api.get("/api/referral/stats"),
  applyCode:     (code: string) => api.post("/api/referral/apply", { code }),
  redeemSession: () => api.post("/api/referral/redeem-session"),
};

export const cashHoldingsApi = {
  list:   () => api.get("/api/cash-holdings"),
  summary: () => api.get("/api/cash-holdings/summary"),
  add:    (amount: number, instrument: string, currency: string, label?: string, ratePct?: number | null, clientId?: string) =>
    api.post("/api/cash-holdings", { amount, instrument, currency, label, rate_pct: ratePct ?? null, client_id: clientId ?? null }),
  update: (id: string, body: { amount?: number; instrument?: string; currency?: string; label?: string; rate_pct?: number | null }) =>
    api.put(`/api/cash-holdings/${id}`, body),
  remove: (id: string) => api.delete(`/api/cash-holdings/${id}`),
};

export const dividendsApi = {
  getIncome: () => api.get("/api/dividends/income"),
};

export const feedbackApi = {
  status: () => api.get("/api/feedback/status"),
  seen:   () => api.post("/api/feedback/seen"),
  submit: (rating: number, message?: string) =>
    api.post("/api/feedback/submit", { rating, message }),
};

export const paperApi = {
  analyze: (
    positions: unknown[], trades: unknown[],
    totalReturnPct: number, cash: number, portfolioValue: number, lang?: string,
  ) => api.post("/api/paper/analyze", {
    positions, trades,
    total_return_pct: totalReturnPct,
    cash,
    portfolio_value: portfolioValue,
    lang,
  }),
};

export const supportApi = {
  chat:         (message: string, history: { role: string; content: string }[]) =>
    api.post("/api/support/chat", { message, history }, { responseType: "text" }),
  createTicket: (subject: string, message: string) =>
    api.post("/api/support/ticket", { subject, message }),
  getTickets:   () => api.get("/api/support/tickets"),
};

export const earningsApi = {
  // Batches of 40 (the server caps one request), each retried once, results
  // merged: a big watchlist + portfolio can never push a portfolio ticker out,
  // and one failed batch never hides the rest. Throws only if EVERY batch fails.
  getCalendar: async (symbols: string[]) => {
    const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += 40) chunks.push(unique.slice(i, i + 40));
    const fetchChunk = async (chunk: string[]) => {
      try {
        return await api.get("/api/earnings/calendar", { params: { symbols: chunk.join(",") } });
      } catch {
        await new Promise((r) => setTimeout(r, 700));
        return api.get("/api/earnings/calendar", { params: { symbols: chunk.join(",") } });
      }
    };
    const settled = await Promise.allSettled(chunks.map(fetchChunk));
    const ok = settled.filter((s): s is PromiseFulfilledResult<any> => s.status === "fulfilled");
    if (chunks.length > 0 && ok.length === 0) throw (settled[0] as PromiseRejectedResult).reason;
    return { data: { earnings: ok.flatMap((s) => s.value.data?.earnings ?? []) } };
  },
  getAnalysis: (symbol: string, shares = 0, avgCost = 0, lang?: string) =>
    api.get(`/api/earnings/analysis/${symbol}`, { params: { shares, avg_cost: avgCost, lang } }),
  getRecentReporters: (symbols: string[]) =>
    api.get("/api/earnings/recent-reporters", { params: { symbols: symbols.join(",") } }),
  getMacroCalendar: (daysAhead = 45, lang?: string, daysBehind = 3) =>
    api.get("/api/earnings/calendar/macro", { params: { days_ahead: daysAhead, lang, days_behind: daysBehind }, timeout: 15000 }),
  getMacroImpact: (eventId: string, lang?: string) =>
    api.get(`/api/earnings/calendar/macro/${eventId}/impact`, { params: { lang } }),
};

export const screenerWeeklyApi = {
  // Diego, 2026-09-23: "necesito que abra en máximo 10 segundos" — the
  // caller controls the timeout so it can try a short, budget-respecting
  // attempt first (MobileWeeklyScreener.tsx) and fall back to a longer
  // best-effort background attempt without blocking the screen past 10s.
  // Was a flat 25s that alone could blow the whole budget on a cache miss.
  getWeekly: (existingTickers: string[] = [], timeoutMs = 25000) =>
    api.get("/api/market/screener/weekly", { params: { tickers: existingTickers.join(",") }, timeout: timeoutMs }),
  getUndervalued: (sector?: string, limit = 10, lang?: string) =>
    api.get("/api/market/screener/undervalued", { params: { sector, limit, lang } }),
  // Diego, 2026-09-24: "el único" Screener Semanal — the real, DCF-backed,
  // per-user picks (same engine + same 5 tickers as the Sunday "Nuvos
  // Radar detectó..." push), not the AI-narrative getWeekly() above.
  getWeeklyOpportunities: (lang?: string, timeoutMs = 25000) =>
    api.get("/api/market/screener/weekly-opportunities", { params: { lang }, timeout: timeoutMs }),
  // Fase 13 P0 (seguridad multiusuario, 2026-12-14; endurecido contra
  // carreras, ronda 2, mismo día): quick-analysis is the ONE real event
  // that increments the backend's weekly VI-search counter (see
  // screener.py's _check_and_increment_vi_search_limit — company-
  // diagnostic itself only ever READS that counter, never increments
  // it). Confirmed in screener.py's quick_analysis handler (line ~2938):
  // the increment happens BEFORE ticker resolution and the real
  // analysis computation — so the counter can advance on the SERVER
  // even when THIS call ultimately fails on the client (timeout, a
  // later 404/500, a dropped connection). `.finally()`, not `.then()`,
  // so a failed call still invalidates — under-invalidating would show
  // the wrong access level, which is worse than one extra fetch.
  quickAnalysis: (query: string, lang?: string, isDefaultView?: boolean) =>
    api.get("/api/market/screener/quick-analysis", { params: { query, lang, is_default_view: isDefaultView }, timeout: 25000 })
      .finally(() => clearAllCachedDiagnostics()),
  // Stage E (onboarding 2.0 mobile parity, 2026-11): the no-auth counterpart
  // already existed server-side for web (3 real searches/week for a true
  // guest, same engine, same data) — mobile just never had a client method
  // for it, so Ruta Empresa here always required an account even though
  // the public contract was already there. See getStableGuestId below.
  quickAnalysisPublic: (query: string, guestId: string, lang?: string, isDefaultView?: boolean) =>
    api.get("/api/market/screener/quick-analysis/public", { params: { query, guest_id: guestId, lang, is_default_view: isDefaultView }, timeout: 25000 })
      .finally(() => clearAllCachedDiagnostics()),
  nifDashboard: (query: string, lang?: string) =>
    api.get("/api/market/screener/nif-dashboard", { params: { query, lang }, timeout: 25000 }),
  // 100s (bumped from 75s, 2026-10-19 — same fix as web's api.ts: AAPL
  // still 404'd at 75s because company_diagnostic_service.py's own peer
  // fan-out had no time budget of its own; now fixed on the backend too,
  // this wider margin covers the rest).
  companyDiagnostic: (query: string, lang?: string) =>
    api.get("/api/market/screener/company-diagnostic", { params: { query, lang }, timeout: 100000 }),
  getValuationBacktest: () => api.get("/api/market/screener/valuation-backtest"),
};

// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): dynamic
// published-instruments catalog, consumed instead of duplicating Web's
// static radarConfirmedPublishedTickers.ts snapshot. Read-only, no auth
// gate (same public tier as qualitativeContentApi). getWithRetry so a
// transient blip/5xx never surfaces as "catalog unavailable" to the
// resolver — see src/lib/radarCatalog.ts for the caching/resolution
// layer built on top of this.
export const radarCatalogApi = {
  getPublishedInstruments: () => getWithRetry("/api/radar/published-instruments", { timeout: 15000 }),
};

// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): the SAME
// public, published+current-only editorial endpoint Web's real
// production Resumen page already calls (frontend/web/src/lib/api.ts's
// own qualitativeContentApi) — no new backend surface. GOOG read-alias
// to GOOGL ported verbatim from Web's own client-side rewrite (the
// backend has zero rows for GOOG in company_qualitative_content; this
// is the one documented exception, not a guess — see Web's api.ts doc
// comment for the full incident history).
export const qualitativeContentApi = {
  get: (ticker: string) =>
    getWithRetry(`/api/qualitative-content/${encodeURIComponent(qualitativeContentTickerForFetch(ticker))}`, { timeout: 20000 }),
};

// Nuvos Radar Reports — export a company's Radar analysis as Excel/
// PowerPoint/Google Sheets (backend/app/api/routes/radar_export.py,
// 2026-12-16). Premium-only; the backend independently re-verifies
// entitlement on every call.
//
// 2026-12-15, P1 remediation: two steps now, same as Web. (1) POST
// /{ticker}/prepare via the shared `api` axios instance — thesis (if
// ever wired up here) travels in the body, never a query string; the
// backend returns a short-lived, single-use opaque download token. (2)
// FileSystem.downloadAsync against a STATIC /download route — a plain
// GET, which is exactly the shape Mobile's GET-only download primitive
// already needs (confirmed by reading both expo-file-system's legacy
// and current TypeScript defs — neither DownloadOptions nor
// DownloadTaskOptions expose an httpMethod/body field).
//
// 2026-12-16, follow-up audit: the download token used to be a path
// segment on that GET — still landed in plaintext in gunicorn/
// uvicorn's own default access log (a live repro proved path and query
// are logged identically). It now travels in a custom
// `X-Radar-Download-Token` header instead, confirmed supported by
// `expo-file-system`'s own types (`headers?: Record<string, string>` —
// a plain string map, no restriction to just Authorization). The
// Authorization header is still built the same way api.ts's own
// interceptor does (SecureStore "access_token") and is never
// overwritten — both headers are sent together.
export const radarExportApi = {
  async downloadXlsx(ticker: string, lang: string, thesis?: { summary?: string; answers?: object } | null): Promise<string> {
    return downloadRadarExportFile(ticker, "xlsx", lang, thesis ?? null);
  },
  async downloadPptx(ticker: string, lang: string, thesis?: { summary?: string; answers?: object } | null): Promise<string> {
    return downloadRadarExportFile(ticker, "pptx", lang, thesis ?? null);
  },
  googleStatus: () => api.get("/api/radar/export/google/status"),
  googleOauthStartUrl: (ticker: string, lang: string) =>
    api.get("/api/radar/export/google/oauth/start", { params: { ticker, lang } }),
};

async function downloadRadarExportFile(
  ticker: string,
  format: "xlsx" | "pptx",
  lang: string,
  thesis: { summary?: string; answers?: object } | null,
): Promise<string> {
  const prep = await api.post(`/api/radar/export/${encodeURIComponent(ticker)}/prepare`, {
    format, lang, thesis,
  });
  const downloadToken = prep.data.download_token as string;

  // expo-file-system's SDK 54 default export dropped cacheDirectory/
  // downloadAsync — same /legacy import ExplainButton.tsx already uses
  // for this exact reason, not a new pattern introduced here.
  const FileSystem = await import("expo-file-system/legacy");
  const token = await SecureStore.getItemAsync("access_token");
  if (!token) throw new Error("not_authenticated");
  const dest = `${FileSystem.cacheDirectory}nuvos-radar-${ticker}.${format}`;
  const url = `${BASE_URL}/api/radar/export/download`;
  const result = await FileSystem.downloadAsync(url, dest, {
    headers: { Authorization: `Bearer ${token}`, "X-Radar-Download-Token": downloadToken },
  });
  if (result.status !== 200) {
    // A non-200 response still writes its (JSON error) body to `dest` —
    // never leave that behind disguised as a real .xlsx/.pptx file.
    await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    if (result.status === 403) throw Object.assign(new Error("premium_required"), { status: 403 });
    throw Object.assign(new Error(`export_failed_${result.status}`), { status: result.status });
  }
  return result.uri;
}

export const simulateApi = {
  whatIf: (
    scenarioType: string,
    scenarioParams: Record<string, unknown>,
    portfolio: unknown[]
  ) => api.post("/api/simulate", { scenario_type: scenarioType, scenario_params: scenarioParams, portfolio }),
};

// Fase 9A: Distribución en mobile — el mismo backend y contrato que la
// web (frontend/web/src/lib/api.ts's portfolioExposureApi), sin motor
// financiero nuevo. Solo lectura. "Antes de invertir"/Historia
// deliberadamente no incluidos todavía (fuera del alcance de esta fase).
export const portfolioExposureApi = {
  get: (portfolioId: string = "default") => getWithRetry(`/api/portfolio-exposure/${portfolioId}`, { timeout: 25000 }),
  getPulse: (portfolioId: string = "default", snapshotType: "month_end" | "on_demand" = "month_end") =>
    getWithRetry(`/api/portfolio-exposure/${portfolioId}/pulse`, { params: { snapshot_type: snapshotType }, timeout: 20000 }),
  // Fase 9B: "Antes de invertir" — estrictamente de solo lectura, nunca
  // escribe en el portafolio real. Monto en el body, nunca en la URL
  // (mismo motivo que la web: no dejarlo en logs/historial del navegador).
  simulate: (portfolioId: string, ticker: string, amount: number) =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/simulate`, { ticker, amount }, { timeout: 25000 }),
  simulateHistory: (portfolioId: string, ticker: string, amount: number, period: "1y" | "3y" | "5y") =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/simulate-history`, { ticker, amount, period }, { timeout: 30000 }),
  // Fase 9 (paridad Web) — "¿Qué habría pasado si hubieras invertido?".
  // Ticker aislado, SIN portfolioId: a diferencia de simulate/
  // simulateHistory, no hay "antes/después" de una composición real.
  buyAndHoldSimulation: (ticker: string, amount: number) =>
    postWithRetry(`/api/portfolio-exposure/buy-and-hold-simulation`, { ticker, amount }, { timeout: 30000 }),
  // Fase 10 (paridad Web) — misma sección, con la posición REAL del
  // usuario: sin monto ni periodo, el backend lee las compras reales ya
  // guardadas en Portafolio para este ticker.
  buyAndHoldRealPosition: (portfolioId: string, ticker: string) =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/buy-and-hold-simulation/real-position`, { ticker }, { timeout: 30000 }),
  // Nuvos Plus — Portfolio Simulator ("Strategy Builder", 2026-12-30),
  // paridad Web (lib/api.ts's portfolioExposureApi.strategySimulation).
  strategySimulation: (
    allocations: Record<string, number>,
    initialCapital: number,
    monthlyContribution: number,
    period: "1y" | "3y" | "5y" | "10y",
    rebalanceFrequency: "none" | "monthly" | "quarterly" | "annual" = "none"
  ) =>
    postWithRetry(
      `/api/portfolio-exposure/strategy-simulation`,
      { allocations, initial_capital: initialCapital, monthly_contribution: monthlyContribution, period, rebalance_frequency: rebalanceFrequency },
      { timeout: 30000 }
    ),
  // ETF X-Ray (2026-12-30) — same exposure math as .get/.simulate, scoped
  // to only the user's ETF holdings (equity positions excluded from the
  // input entirely). Lives inside Explorar ETFs, not Distribución.
  getEtfOnly: (portfolioId: string = "default") => getWithRetry(`/api/portfolio-exposure/etf-xray/${portfolioId}`, { timeout: 25000 }),
  simulateEtfAddition: (portfolioId: string, ticker: string, amount: number) =>
    postWithRetry(`/api/portfolio-exposure/etf-xray/${portfolioId}/simulate`, { ticker, amount }, { timeout: 25000 }),
  // Portfolio X-Ray (2026-12-31) — motor REAL de correlación/correlación en
  // caídas, reemplaza el prototipo de demostración. Ver
  // backend/app/services/portfolio_exposure/correlation.py para el
  // contrato exacto de la respuesta.
  getCorrelation: (portfolioId: string = "default") => getWithRetry(`/api/portfolio-exposure/correlation/${portfolioId}`, { timeout: 30000 }),
  // Portfolio Builder Fase 5 (2027-01-01, paridad Web) — el mismo
  // diagnóstico de correlación/riesgo, pero para un portafolio
  // HIPOTÉTICO (armado en Strategy Lab, guardado o no). POST porque las
  // asignaciones van en el body. Sin retry: el body cambia con cada
  // portafolio elegido, no hay portfolioId que reintentar.
  getHypotheticalCorrelation: (allocations: Record<string, number>, name?: string) =>
    api.post("/api/portfolio-exposure/correlation/hypothetical", { allocations, name }, { timeout: 30000 }),
};

// Portfolio Builder Fase 5 (2027-01-01, paridad Web con
// frontend/web/src/lib/api.ts's savedPortfoliosApi) — CRUD de portafolios
// hipotéticos guardados. create/update/delete sin retry: una mutación
// reintentada a ciegas podría duplicar o corromper el guardado.
export const savedPortfoliosApi = {
  list: () => api.get("/api/saved-portfolios"),
  get: (portfolioKey: string) => api.get(`/api/saved-portfolios/${portfolioKey}`),
  create: (body: {
    name: string;
    allocations: { ticker: string; weight_pct: number }[];
    initial_capital?: number;
    monthly_contribution?: number;
    period?: string;
    rebalance_frequency?: string;
  }) => api.post("/api/saved-portfolios", body),
  update: (portfolioKey: string, body: Partial<{
    name: string;
    allocations: { ticker: string; weight_pct: number }[];
    initial_capital: number;
    monthly_contribution: number;
    period: string;
    rebalance_frequency: string;
  }>) => api.patch(`/api/saved-portfolios/${portfolioKey}`, body),
  duplicate: (portfolioKey: string) => api.post(`/api/saved-portfolios/${portfolioKey}/duplicate`),
  remove: (portfolioKey: string) => api.delete(`/api/saved-portfolios/${portfolioKey}`),
};

// Fase 9C §3: Explorador y Comparador de ETFs en mobile — mismos 5
// endpoints y mismo contrato que la web (frontend/web/src/lib/api.ts
// líneas 887-893), sin cálculo financiero nuevo. Solo lectura, sin
// gate de admin/premium (igual que el backend desde Fase 8C).
export const etfApi = {
  getOverview: (ticker: string, lang: string = "es") =>
    api.get(`/api/etf/${encodeURIComponent(ticker)}`, { params: { lang }, timeout: 20000 }),
  search: (q: string, limit = 20, offset = 0) => api.get("/api/etf/search", { params: { q, limit, offset } }),
  getCategories: () => api.get("/api/etf/categories"),
  getCards: (tickers: string[], lang: string = "es") =>
    api.get("/api/etf/cards", { params: { tickers: tickers.join(","), lang } }),
  compare: (tickers: string[], lang: string = "es") =>
    api.get("/api/etf/compare", { params: { tickers: tickers.join(","), lang }, timeout: 20000 }),
};

// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab. Mismo contrato que
// frontend/web/src/lib/api.ts's portfolioLabApi — estrictamente de solo
// lectura, sin portfolioId, nada se persiste del lado del backend.
export const portfolioLabApi = {
  analyze: (positions: { ticker: string; weight_pct: number }[]) =>
    api.post("/api/portfolio-lab/analyze", { positions }, { timeout: 25000 }),
};

// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership. Mismo contrato
// que frontend/web/src/lib/api.ts's etfTotalOwnershipApi.
export const etfTotalOwnershipApi = {
  simulate: (tickers: string[], initialCapital: number, monthlyContribution: number, annualReturnPct: number) =>
    api.post("/api/etf/total-ownership/simulate", {
      tickers, initial_capital: initialCapital, monthly_contribution: monthlyContribution, annual_return_pct: annualReturnPct,
    }, { timeout: 20000 }),
};


export const watchlistExtApi = {
  batchPrices: (tickers: string[]) =>
    api.post("/api/watchlist/batch-prices", { tickers }),
};

export const watchlistServerApi = {
  getAll:  () => api.get("/api/watchlist"),
  add:     (ticker: string, name?: string) => api.post("/api/watchlist", { ticker, name }),
  remove:  (ticker: string) => api.delete(`/api/watchlist/${ticker}`),
};

export const priceAlertsApi = {
  list:   () => api.get("/api/price-alerts"),
  create: (
    ticker: string,
    targetPrice: number,
    condition: "above" | "below" | "range",
    name?: string,
    targetPriceHigh?: number
  ) =>
    api.post("/api/price-alerts", {
      ticker,
      target_price: targetPrice,
      target_price_high: targetPriceHigh,
      condition,
      name,
    }),
  remove: (ticker: string) => api.delete(`/api/price-alerts/${ticker}`),
};

export const decisionsApi = {
  log: (decision: Record<string, unknown>) => api.post("/api/decisions/log", decision),
  getAll: (limit = 50) => api.get("/api/decisions", { params: { limit } }),
  getBiases: () => api.get("/api/decisions/biases"),
  deleteOne: (id: string) => api.delete(`/api/decisions/${id}`),
  deleteAll: () => api.delete("/api/decisions"),
};

export const graphApi = {
  getCompanyTimeline: (ticker: string, limit = 100) => api.get(`/api/graph/company/${ticker}`, { params: { limit } }),
  getThenNow: (ticker: string) => api.get(`/api/graph/company/${ticker}/then-now`),
  getGlobalTimeline: (limit = 100) => api.get("/api/graph/timeline", { params: { limit } }),
  getMetrics: () => api.get("/api/graph/metrics"),
};


export const brokerageApi = {
  createLinkToken:      ()                              => api.post("/api/brokerage/plaid/link-token"),
  exchangePlaidToken:   (publicToken: string, institutionId: string, institutionName: string) =>
    api.post("/api/brokerage/plaid/exchange", { public_token: publicToken, institution_id: institutionId, institution_name: institutionName }),
  getPlaidHoldings:     ()                              => api.get("/api/brokerage/plaid/holdings"),
  connectIOL:           (username: string, password: string) =>
    api.post("/api/brokerage/iol/connect", { username, password }),
  getIOLHoldings:       ()                              => api.get("/api/brokerage/iol/holdings"),
  listConnections:      ()                              => api.get("/api/brokerage/connections"),
  deleteConnection:     (id: string)                    => api.delete(`/api/brokerage/connections/${id}`),
  syncAll:              ()                              => api.post("/api/brokerage/sync"),
};


export const benchmarkApi = {
  getMine: () => api.get("/api/benchmark/me"),
};

// Paridad Web (lib/api.ts's annualReturnsApi): mismos endpoints que
// backend/app/api/routes/annual_returns.py — "Mis rendimientos anuales"
// en Perfil debe estar sincronizado con Web, no ser una copia mobile-only.
export interface AnnualReturnRow {
  year: number;
  return_pct: number;
  note: string | null;
  updated_at: string | null;
  source?: "live" | "manual";
  benchmark_return_pct?: number | null;
}
export interface AnnualReturnStats {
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
export interface AnnualReturnBenchmarkInfo {
  ticker: string;
  label: string;
  stats: AnnualReturnStats;
}
export interface AnnualReturnsResponse {
  returns: AnnualReturnRow[];
  stats: AnnualReturnStats;
  benchmark: AnnualReturnBenchmarkInfo | null;
}

export const annualReturnsApi = {
  list: () => api.get<AnnualReturnsResponse>("/api/annual-returns"),
  save: (year: number, return_pct: number, note?: string | null) =>
    api.put<AnnualReturnsResponse>(`/api/annual-returns/${year}`, { return_pct, note: note ?? null }),
  remove: (year: number) => api.delete<AnnualReturnsResponse>(`/api/annual-returns/${year}`),
};

export const financialProfileApi = {
  get: () => api.get("/api/profile/financial"),
  update: (fields: Partial<{
    net_worth_usd: number;
    monthly_expenses_usd: number;
    currency: string;
    preferred_language: string;
    investing_style: string;
    time_horizon_years: number;
    financial_freedom_target_usd: number;
  }>) => api.patch("/api/profile/financial", fields),
  getGoals: () => api.get("/api/profile/financial/goals"),
  addGoal: (goal: { goal_type: string; label?: string; target_usd?: number; target_date?: string; is_primary?: boolean }) =>
    api.post("/api/profile/financial/goals", goal),
  deleteGoal: (id: string) => api.delete(`/api/profile/financial/goals/${id}`),
  getSectors: () => api.get("/api/profile/financial/sectors"),
  setSectors: (sectors: string[]) => api.put("/api/profile/financial/sectors", { sectors }),
};

// Fase 2C (Financial Intelligence Graph, Vault Mobile parity — see
// docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE2C.md): brings this client
// up to the same contract Web's libraryApi already uses (Fase 2A/2B) —
// q/offset on list, facets(), and entity_refs on save/update.
export interface VaultEntityRef { type: "ticker"; value: string; }

export const libraryApi = {
  list: (params?: { ticker?: string; item_type?: string; q?: string; limit?: number; offset?: number }) =>
    api.get("/api/library", { params }),
  facets: () => api.get("/api/library/facets"),
  get: (id: string) => api.get(`/api/library/${id}`),
  save: (item: {
    item_type: string; title: string; body?: string; ticker?: string;
    source?: "user" | "ai"; file_url?: string; metadata?: object; entity_refs?: VaultEntityRef[];
  }) => api.post("/api/library", item),
  update: (id: string, patch: { title?: string; body?: string; entity_refs?: VaultEntityRef[] }) =>
    api.patch(`/api/library/${id}`, patch),
  delete: (id: string) => api.delete(`/api/library/${id}`),
};

// Nuvos Vault — Mobile parity build (2026-12-29), Overview phase. Every
// field below mirrors Web's own vaultApi/types in frontend/web/src/lib/
// api.ts EXACTLY, which itself mirrors backend/app/api/routes/vault.py
// and its 4 service modules field-for-field — nothing here is inferred
// from a Mobile-side need. See that file's own doc comment for the full
// reasoning (items/available split, compound cursor, personal-vs-global
// separation in Research, entity/links shape in Connections). Only
// getOverview() has a Mobile UI consuming it so far (app/vault/index.tsx)
// — the rest of this contract is declared now so later phases (Research,
// Decisions, Timeline, Connections) don't need another pass through this
// file.
export interface VaultEvidenceClaim {
  text: string;
  kind: "fact" | "inference" | "ai_opinion";
  source?: string | null;
  source_date?: string | null;
  confidence: "low" | "medium" | "high";
}

export interface VaultEvent {
  id: string;
  user_id: string;
  event_type: string;
  title: string;
  description: string | null;
  source_module: string;
  entity_type: string | null;
  entity_id: string | null;
  ticker: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
  created_at: string;
  dedup_key: string | null;
}

export interface VaultUserThesis {
  id: string;
  user_id: string;
  ticker: string;
  version: number;
  parent_thesis_id: string | null;
  forked_from_draft_id: string | null;
  thesis_summary: string;
  strengths: VaultEvidenceClaim[];
  critical_variables: VaultEvidenceClaim[];
  key_risks: VaultEvidenceClaim[];
  invalidation_events: VaultEvidenceClaim[];
  is_current: boolean;
  created_at: string;
  edited_at: string | null;
}

/** research_thesis_drafts row — GLOBAL (Nuvos's own, no user_id column).
 * Never attribute this to a specific user in the UI. */
export interface VaultNuvosThesisDraft {
  id: string;
  ticker: string;
  generated_at: string;
  based_on_snapshot_id: string | null;
  thesis_summary: string;
  strengths: VaultEvidenceClaim[];
  critical_variables: VaultEvidenceClaim[];
  key_risks: VaultEvidenceClaim[];
  invalidation_events: VaultEvidenceClaim[];
  confidence: "low" | "medium" | "high";
}

/** company_valuations row (migration 114) — GLOBAL, same reasoning as
 * VaultNuvosThesisDraft above. */
export interface VaultCompanyValuation {
  id: string;
  ticker: string;
  intrinsic_value_usd: number | null;
  currency: string;
  methodology: string;
  model_version: string;
  financial_report_period: string | null;
  computed_at: string;
  assumptions: Record<string, unknown> | null;
  validation_status: "valid" | "insufficient_data" | "failed";
  error_detail: string | null;
  is_current: boolean;
  created_at: string;
}

export interface VaultDecision {
  id: string;
  user_id: string;
  action: string;
  ticker: string;
  price_at_action: number | null;
  portfolio_value_at_action: number | null;
  trigger: string;
  notes: string | null;
  quiz_answers: { question: string; answer: string }[] | null;
  thesis: Record<string, unknown> | null;
  created_at: string;
}

export interface VaultOverviewSavedItem {
  id: string;
  item_type: string;
  ticker: string | null;
  title: string;
  is_favorite: boolean;
  created_at: string;
}

export interface VaultOverviewGoal {
  id: string;
  goal_type: string;
  label: string | null;
  target_usd: number | null;
  target_date: string | null;
  is_primary: boolean;
  created_at: string;
}

/** `items: null` + `available: false` means this one source failed to
 * query right now — NEVER render identically to `items: []` (genuinely
 * empty). */
export interface VaultOverviewSection<T> {
  items: T[] | null;
  available: boolean;
}

export interface VaultOverviewResponse {
  recent_activity: VaultOverviewSection<VaultEvent>;
  active_theses: VaultOverviewSection<VaultUserThesis>;
  recent_decisions: VaultOverviewSection<VaultDecision>;
  financial_goals: VaultOverviewSection<VaultOverviewGoal>;
  saved_items: VaultOverviewSection<VaultOverviewSavedItem>;
  /** false if ANY section above failed — never present a degraded
   * Overview as a complete one. */
  complete: boolean;
  degraded_sources: string[];
}

export interface VaultTimelineResponse {
  events: VaultEvent[];
  next_cursor: string | null;
}

export interface VaultResearchOverviewResponse {
  theses: VaultUserThesis[];
}

export interface VaultResearchDetailResponse {
  ticker: string;
  my_thesis: VaultUserThesis | null;
  thesis_history: VaultUserThesis[];
  thesis_history_total: number;
  nuvos_draft: VaultNuvosThesisDraft | null;
  valuation: VaultCompanyValuation | null;
  saved_documents: {
    id: string; item_type: string; ticker: string | null; title: string; created_at: string;
  }[];
}

export interface VaultDecisionsResponse {
  decisions: VaultDecision[];
  next_cursor: string | null;
}

export type VaultConnectionEntityType = "library_item" | "thesis_version" | "goal" | "investment_decision";

export interface VaultLinkTarget {
  id: string;
  ticker?: string;
  version?: number;
  thesis_summary?: string;
  is_current?: boolean;
  goal_type?: string;
  label?: string | null;
  target_usd?: number | null;
}

export interface VaultLink {
  id: string;
  to_type: "thesis_version" | "goal";
  to_ref: string;
  created_at: string;
  target: VaultLinkTarget | null;
}

export interface VaultLinkReverseItem {
  id: string;
  from_item_id: string;
  created_at: string;
  item: { id: string; title: string; item_type: string; ticker: string | null } | null;
}

export interface VaultConnectionLibraryItemEntity {
  id: string; item_type: string; ticker: string | null; title: string; created_at: string;
}
export interface VaultConnectionThesisVersionEntity {
  id: string; ticker: string; version: number; thesis_summary: string; is_current: boolean; created_at: string;
}
export interface VaultConnectionGoalEntity {
  id: string; goal_type: string; label: string | null; target_usd: number | null; created_at: string;
}
export interface VaultConnectionDecisionEntity {
  id: string; ticker: string; action: string; trigger: string; created_at: string;
}
export type VaultConnectionEntity =
  | VaultConnectionLibraryItemEntity
  | VaultConnectionThesisVersionEntity
  | VaultConnectionGoalEntity
  | VaultConnectionDecisionEntity;

export interface VaultConnectionsResponse {
  entity_type: VaultConnectionEntityType;
  entity_id: string;
  entity: VaultConnectionEntity | null;
  links: (VaultLink | VaultLinkReverseItem)[];
}

export const vaultApi = {
  getOverview: () => api.get<VaultOverviewResponse>("/api/vault/overview"),
  getTimeline: (params: {
    limit?: number; before?: string; ticker?: string; event_type?: string; entity_type?: string;
  } = {}) => api.get<VaultTimelineResponse>("/api/vault/timeline", { params }),
  getResearchOverview: (limit?: number) =>
    api.get<VaultResearchOverviewResponse>("/api/vault/research", { params: { limit } }),
  getResearchDetail: (ticker: string) =>
    api.get<VaultResearchDetailResponse>("/api/vault/research", { params: { ticker } }),
  getDecisions: (params: { limit?: number; before?: string } = {}) =>
    api.get<VaultDecisionsResponse>("/api/vault/decisions", { params }),
  getConnections: (entityType: VaultConnectionEntityType, entityId: string) =>
    api.get<VaultConnectionsResponse>("/api/vault/connections", {
      params: { entity_type: entityType, entity_id: entityId },
    }),
};

export const weeklyRitualsApi = {
  getQuestion: (lang?: string) => api.get("/api/weekly-rituals/question", { params: { lang } }),
  vote: (choice: "a" | "b") => api.post("/api/weekly-rituals/question/vote", { choice }),
  getSundayPrep: () => api.get("/api/weekly-rituals/sunday-prep"),
  saveReflection: (body: { went_well?: string; learned?: string; would_do_differently?: string }) =>
    api.post("/api/weekly-rituals/reflection", body),
  getReflectionHistory: () => api.get("/api/weekly-rituals/reflection/history"),
  getPortfolioReview: () => api.get("/api/weekly-rituals/portfolio-review"),
};

export const morningBriefFullApi = {
  get: (timeout?: number) => api.get("/api/morning-brief", timeout ? { timeout } : undefined),
};

export const smartAlertsApi = {
  getTeaser: () => api.get("/api/smart-alerts/teaser"),
};

export const voiceCallsApi = {
  list: () => api.get("/api/voice/calls"),
  get: (id: string) => api.get(`/api/voice/calls/${id}`),
  delete: (id: string) => api.delete(`/api/voice/calls/${id}`),
};

// Mirror of web's researchEngineApi — only the subset the Bitácora de
// Inversión ("Tus tesis") screen needs, see frontend/web/src/lib/api.ts
// for the full set.
export const researchEngineApi = {
  saveMyThesis: (ticker: string, body: {
    thesis_summary: string; strengths?: string[]; critical_variables?: string[];
    key_risks?: string[]; invalidation_events?: string[];
  }) => api.post(`/api/research-engine/company/${ticker}/thesis/mine`, body),
  getAllMyTheses: () => api.get("/api/research-engine/theses/mine"),
  getMyThesis: (ticker: string) =>
    api.get(`/api/research-engine/company/${ticker}/thesis/mine`),
  getThesisHistory: (ticker: string) =>
    api.get(`/api/research-engine/company/${ticker}/thesis/history`),
  reviewThesis: (ticker: string, lang?: string) =>
    api.post(`/api/research-engine/company/${ticker}/thesis/review`, {}, { params: { lang }, timeout: 30000 }),
  // Fase 3C (Financial Intelligence Graph) — Thesis vs. Reality, read-only
  // (never creates a new thesis version; "Revisar" above is the one action
  // that does). Same endpoint/shape web's journal page already consumes —
  // see docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3A.md.
  getThesisVsReality: (ticker: string, lang?: string) =>
    api.get<ThesisVsReality>(`/api/research-engine/company/${ticker}/thesis-vs-reality`, { params: { lang }, timeout: 30000 }),
};

// Fase 3C — mirrors web's src/lib/api.ts ThesisVsReality* types exactly
// (three bands, never fused — see backend's thesis_vs_reality_service.py).
export interface ThesisVsRealityValuationSummary {
  intrinsic_value_usd: number | null;
  currency: string | null;
  methodology: string | null;
  model_version: string | null;
  computed_at: string | null;
  discount_rate_pct: number | null;
  bear: number | null;
  bull: number | null;
  dual_track: Record<string, unknown> | null;
}

export interface ThesisVsRealityQuantitative {
  available: boolean;
  reason?: string;
  model_version_matches?: boolean;
  historical?: ThesisVsRealityValuationSummary;
  current?: ThesisVsRealityValuationSummary;
}

export interface ThesisVsRealityRiskEntry { category: string; explanation: string; [k: string]: unknown }

export interface ThesisVsRealityRisks {
  available: boolean;
  reason?: string;
  as_of_version?: number;
  current_version?: number;
  added?: ThesisVsRealityRiskEntry[];
  removed?: ThesisVsRealityRiskEntry[];
}

export interface ThesisVsRealityClaim { text: string; kind: string; source: string; confidence: string }

export interface ThesisVsRealityQualitative {
  available: boolean;
  reason?: string;
  what_changed?: string | null;
  thesis_change_explanation?: string | null;
  confirmed_variables?: ThesisVsRealityClaim[];
  broken_variables?: ThesisVsRealityClaim[];
  still_valid_risks?: ThesisVsRealityClaim[];
  invalidated_risks?: ThesisVsRealityClaim[];
  new_risks?: ThesisVsRealityClaim[];
}

export interface ThesisVsReality {
  ticker: string;
  thesis_created_at: string;
  quantitative: ThesisVsRealityQuantitative;
  risks: ThesisVsRealityRisks;
  qualitative: ThesisVsRealityQualitative;
}

// Stable, anonymous per-device id — mirrors web's getGuestId() (localStorage
// UUID). NOT the same as MOBILE_CHAT_GUEST_ID above (a fresh random value
// per module load, fine for that feature's lenient per-session quota) —
// this one is persisted across app restarts because it backs a real
// weekly counter (Radar's 3 free guest searches/week) that must survive
// closing and reopening the app.
const GUEST_ID_KEY = "nuvos_guest_id";
let _cachedGuestId: string | null = null;
export async function getStableGuestId(): Promise<string> {
  if (_cachedGuestId) return _cachedGuestId;
  try {
    let id = await AsyncStorage.getItem(GUEST_ID_KEY);
    if (!id) {
      id = `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await AsyncStorage.setItem(GUEST_ID_KEY, id);
    }
    _cachedGuestId = id;
    return id;
  } catch {
    return `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export default api;
