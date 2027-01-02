import axios from "axios";
import { apiBase } from "./apiBase";
import type { DetailLevel } from "./detailLevel";
import { clearAllCachedCompanyDiagnostics } from "./radarDiagnosticCache";

const BASE_URL = apiBase();

// `withCredentials: true` is what makes the browser send/receive the httpOnly
// `access_token`/`refresh_token` cookies the backend now sets on login/register/
// refresh — the token is never read into JS here, so an XSS bug on this site
// can no longer exfiltrate it from localStorage the way it used to.
const api = axios.create({ baseURL: BASE_URL, withCredentials: true });

// Auto-refresh on 401 — the request itself carries no token; the cookie does.
let isRefreshing = false;
let failedQueue: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

const flushQueue = (error: unknown) => {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve()));
  failedQueue = [];
};

api.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;

    const status = error.response?.status;
    if (status !== 401 || original._retry) return Promise.reject(error);

    // Only chase a refresh (and the forced-logout fallback below) when the
    // app actually believed it had a session — i.e. useAuthStore's
    // persisted userId is set. A true guest, or the very first probe request
    // that decides whether to enter guest mode (profileApi.get() on "/",
    // SubscriptionStatusProvider's fetchStatus on mount), never had one, so
    // this 401 is expected, not an expiring session.
    //
    // This used to be a raw `nuvos_guest === "1"` localStorage check instead,
    // which lost a real race: entering guest mode (enterGuestMode()) itself
    // calls clearAuth() and only sets nuvos_guest AFTER it resolves — but
    // clearAuth() awaits several network calls (portfolio flush, logout,
    // Supabase signOut), the same slow work this interceptor's own
    // fire-and-forget clearAuth() call below does for the 401 that triggered
    // guest mode in the first place. Whichever finished last would win, and
    // the interceptor's call frequently finished after nuvos_guest was
    // already set, wiping it right back out — guests were being silently
    // kicked out of guest mode within moments of landing on any page.
    // Gating on whether a session was ever believed to exist sidesteps the
    // race instead of trying to win it: a real guest's userId is never set,
    // so this branch is skipped every time, and clearAuth() is never called
    // from here at all in that case.
    try {
      const { useAuthStore } = await import("./store");
      if (!useAuthStore.getState().userId) {
        return Promise.reject(error);
      }
    } catch {}

    if (isRefreshing) {
      return new Promise<void>((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      }).then(() => api(original));
    }

    original._retry = true;
    isRefreshing = true;

    const refreshOnce = () => axios.post(`${BASE_URL}/api/auth/refresh`, {}, { withCredentials: true });
    const statusOf = (e: unknown) => (e as { response?: { status?: number } })?.response?.status;
    try {
      // No body needed — the backend reads the refresh_token cookie itself.
      // The response's Set-Cookie header refreshes both cookies automatically;
      // there's nothing for JS to store.
      await refreshOnce();
      flushQueue(null);
      return api(original);
    } catch (refreshErr) {
      // Diego, 2026-10-02: "deja la sesión iniciada siempre". Only an
      // explicit rejection (401/403) can end the session — the backend now
      // answers 503 for any network/Supabase hiccup, which leaves the cookie
      // alone so the user stays signed in and the next request just retries.
      if (statusOf(refreshErr) === 401 || statusOf(refreshErr) === 403) {
        // Another tab may have rotated the refresh token a moment ago — the
        // cookie jar is shared, so this tab may already hold a fresh session.
        // Check that (and give one more refresh a chance) before giving up.
        try {
          await new Promise((r) => setTimeout(r, 800));
          const retried = await api({ ...original, _retry: true });
          flushQueue(null);
          return retried;
        } catch (retryErr) {
          if (statusOf(retryErr) !== 401) { flushQueue(retryErr); return Promise.reject(retryErr); }
        }
        try {
          await refreshOnce();
          flushQueue(null);
          return api(original);
        } catch (secondErr) {
          if (statusOf(secondErr) !== 401 && statusOf(secondErr) !== 403) {
            flushQueue(secondErr);
            return Promise.reject(secondErr);
          }
        }
        // The server has really ended this session — clear it and ask to log in.
        try { await axios.post(`${BASE_URL}/api/auth/logout`, {}, { withCredentials: true }); } catch {}
        import("./store").then(({ useAuthStore }) => {
          useAuthStore.getState().setSessionExpired(true);
          useAuthStore.getState().clearAuth();
        }).catch(() => {});
      }
      flushQueue(refreshErr);
      return Promise.reject(refreshErr);
    } finally {
      isRefreshing = false;
    }
  }
);

export const auth = {
  register: (email: string, password: string, language?: string) =>
    api.post("/api/auth/register", { email, password, language }),
  login: (email: string, password: string) =>
    api.post("/api/auth/login", { email, password }),
  logout: () => api.post("/api/auth/logout"),
  // Renews the session from the 90-day httpOnly refresh cookie (no body).
  refresh: () => api.post("/api/auth/refresh", {}),
  deleteAccount: () => api.delete("/api/auth/account"),
  // Self-serve "portabilidad" right the Privacy Policy promises — added
  // 2026-09-08 (pre-launch audit); previously only fulfillable by emailing
  // legal@nuvosai.com.
  exportData: () => api.get("/api/auth/export-data"),
  forgotPassword: (email: string) =>
    api.post("/api/auth/forgot-password", { email }),
  // SMS recovery (forgot-password-sms) is intentionally not exposed here —
  // Twilio isn't provisioned, so it would silently fail. Email-only for now.
  resetPassword: (email: string, code: string, new_password: string) =>
    api.post("/api/auth/reset-password", { email, code, new_password }),
  setSession: (access_token: string, refresh_token?: string) =>
    api.post("/api/auth/set-session", { access_token, refresh_token }),
};

export const profile = {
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

export const chat = {
  getHistory: (since?: string) => api.get("/api/chat/history", since ? { params: { since } } : undefined),
  deleteHistory: (sessionId: string) => api.delete(`/api/chat/history/${encodeURIComponent(sessionId)}`),
  saveMessage: (role: string, content: string, sessionId?: string | null) =>
    api.post("/api/chat/save-message", { role, content, session_id: sessionId }),
  transcribe: (blob: Blob) => {
    const form = new FormData();
    form.append("audio", blob, "recording.webm");
    return api.post("/api/chat/transcribe", form, { headers: { "Content-Type": "multipart/form-data" } });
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
    isGuest?: boolean,
    guestId?: string,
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
      // generating it, instead of depending on this tab surviving long
      // enough to come back and call saveMessage() afterwards.
      session_id: sessionId ?? null,
    };
    // No-auth counterpart for guests ("Explorar sin cuenta") — same real
    // Arthur, same dual-routing/Haiku tier a free account gets, gated by a
    // much smaller weekly allowance (see the backend route's own
    // docstring) instead of every message just 401ing like it used to.
    // Diego, 2026-09-29: Arthur must answer EVERY visitor. Anyone without a
    // working session (never logged in, not in "guest mode", or an expired
    // session) used to hit the authenticated route and get a 401 on every
    // try — now they're answered through the guest route instead.
    const gid = guestId || chatGuestId();
    const askAsGuest = () => postChatWithRetry("/api/chat/message/public", payload, { params: { guest_id: gid } });
    let res;
    if (isGuest) {
      res = await askAsGuest();
    } else {
      try {
        res = await postChatWithRetry("/api/chat/message", payload);
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        // 401/403 = no usable session; undefined/5xx = the full pipeline is
        // down even after retries — the lighter guest pipeline is the last
        // resort before ever showing an error. 429 (limits) stays a 429.
        if (status === 429) throw err;
        res = await askAsGuest();
      }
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

// Stable anonymous id for the guest chat route (same localStorage key as
// store.ts's getGuestId — duplicated here to avoid an api<->store import cycle).
function chatGuestId(): string {
  try {
    let id = localStorage.getItem("nuvos_guest_id");
    if (!id) {
      id = (crypto as { randomUUID?: () => string }).randomUUID?.() ?? `g-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem("nuvos_guest_id", id);
    }
    return id;
  } catch {
    return `g-${Date.now()}`;
  }
}

// Diego, 2026-09-29: "Arthur SIEMPRE tiene que contestar". A dropped
// connection, a timeout, a 5xx or a backend redeploy swap used to surface
// as "No se pudo conectar" on the very first screen ad traffic lands on.
// Retries those automatically (the user just keeps seeing Arthur typing);
// 4xx (429 limits, 401) are real answers and pass straight through.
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

// Nuvos Plus Fase 4C, 2026-11: the local dev proxy (Next's rewrites()) has
// a confirmed, pre-existing instability under concurrent load — "Failed to
// proxy ... ECONNRESET" hits /api/market/* endpoints constantly in this
// environment, dropping the connection even when the backend itself
// finished and logged a real 200. Same class of failure postChatWithRetry
// already handles for chat (status undefined/408/5xx = transient, retry;
// anything else = a real answer, pass through). Generic GET version so any
// read-only call can opt in without duplicating the retry loop.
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

// Same retry contract as getWithRetry, for a POST that's actually
// side-effect-free on the backend (the simulate endpoint is read-only
// despite the verb — see combiner.py's own "never writes" discipline) —
// safe to retry exactly like a GET.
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

// Importación automática por correo — see backend app/services/inbound_import.py.
export const importsApi = {
  getEmailAlias: () => api.get<{ address: string }>("/api/imports/email-alias"),
  apply: (importId: string, portfolioId?: string | null) =>
    api.post(`/api/imports/${encodeURIComponent(importId)}/apply`, { portfolio_id: portfolioId ?? null }),
  dismiss: (importId: string) => api.post(`/api/imports/${encodeURIComponent(importId)}/dismiss`),
};

export const market = {
  getSummary: () => api.get("/api/market/summary"),
  getIndices: () => api.get("/api/market/indices"),
  // No-auth counterpart of getIndices — real index data (public info),
  // used on Home for guests browsing without a session (see the backend
  // route's own docstring).
  getIndicesPublic: () => api.get("/api/market/indices/public"),
  getAsset: (symbol: string) => api.get(`/api/market/asset/${symbol}`),
  getPrices: (symbols: string[]) => api.post("/api/market/prices", { symbols }),
  analyzePortfolio: (positions: { ticker: string; shares: number; avg_price: number; name?: string; current_price?: number }[]) =>
    api.post("/api/simulate/analyze-portfolio", { positions }),
  analyzeScreenshot: (imageData: string, imageType: string, currency = "USD") =>
    api.post("/api/market/portfolio/from-screenshot", { image: imageData, type: imageType, currency }),
  analyzePdf: (file: File, currency = "USD") => {
    const form = new FormData();
    form.append("file", file);
    form.append("currency", currency);
    return api.post("/api/market/portfolio/from-pdf", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
  },
  getMovers: (threshold?: number) =>
    api.get("/api/market/movers", { params: { threshold } }),
  getEarnings: () => api.get("/api/market/earnings"),
  getChart: (ticker: string, period = "1d") =>
    api.get(`/api/market/chart/${encodeURIComponent(ticker)}`, { params: { period } }),
  getNews: (symbols: string[]) =>
    api.get("/api/market/news", { params: { symbols: symbols.join(",") } }),
  getIndexNews: (symbol: string) =>
    api.get("/api/market/index-news", { params: { symbol } }),
  alertContext: (ticker: string, change_pct: number) =>
    api.post("/api/market/screener/alert-context", { ticker, change_pct }),
  searchTickers: (q: string) => getWithRetry("/api/market/search", { params: { q } }),
  // Nuvos Radar — chips combinables (Fase 4, 2026-12-28): one cheap,
  // cache-first snapshot of every published Radar ticker's sector/price/
  // Fair Value verdict/Score Nuvos, used to filter the sector+quality+
  // valuation chips client-side without a network call per click.
  radarDirectory: () => getWithRetry("/api/market/radar-directory"),
  getQuoteDetails: (symbols: string[]) =>
    api.get("/api/market/quote-details", { params: { symbols: symbols.join(",") } }),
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
  summarizeNews: (title: string, url: string) =>
    api.post("/api/market/summarize-news", { title, url }),
  screener: (sector: string | null, query: string) =>
    api.post("/api/market/screener", { sector, query }),
  getPortfolioReturns: (
    positions: { ticker: string; shares: number; purchase_date?: string | null; avg_price?: number | null }[],
    closedPositions?: { ticker: string; shares: number; avg_price: number; close_price: number; purchase_date?: string | null; close_date?: string | null }[],
    inceptionDate?: string | null
  ) =>
    api.post("/api/market/portfolio-returns", { positions, closed_positions: closedPositions ?? [], inception_date: inceptionDate ?? null }),
  getPortfolioChart: (positions: { ticker: string; shares: number; purchase_date?: string | null; avg_price?: number | null }[], period: string) =>
    api.post("/api/market/portfolio-chart", { positions, period }),
  getSectors: (tickers: string[]) =>
    api.post<{ sectors: Record<string, string>; sector_groups: Record<string, string> }>("/api/market/sectors", { tickers }),
  getFinancials: (ticker: string, limit = 5) =>
    api.get(`/api/stocks/${encodeURIComponent(ticker)}/financials`, { params: { limit } }),
  getHistoricalBacktest: (positions: { ticker: string; shares: number; avg_price: number }[]) =>
    api.post("/api/market/portfolio/historical-backtest", { positions }),
};

export const learn = {
  getScenario: (difficulty: string) => api.post("/api/learn/scenario", { difficulty }),
  submitScenarioResult: (scenarioId: string, choice: string, difficulty: string) =>
    api.post("/api/learn/scenario/result", { scenario_id: scenarioId, choice, difficulty }),
  syncStreak: (streak: number, lastLearnDate: string, completedTopicIds?: string[]) =>
    api.post("/api/learn/streak/sync", { streak, last_learn_date: lastLearnDate, completed_topic_ids: completedTopicIds }),
  claimMilestone: (days: number) =>
    api.post("/api/learn/streak/milestone-claim", { days }),
  getHallOfFame: () => api.get("/api/learn/hall-of-fame"),
  // Direct, minimal Haiku call — no Arthur context/personalization needed
  // for a fixed topic definition, so this skips the full chat pipeline
  // entirely and comes back in ~1s instead of several seconds.
  getFlashcard: (title: string) => api.post("/api/learn/flashcard", { title }),
};

export const insights = {
  get: (lang?: string) => api.get("/api/profile/insights", { params: { lang } }),
};

export const mentorLetter = {
  get: () => api.get("/api/profile/mentor-letter"),
};

export const referral = {
  getCode:       () => api.get("/api/referral/code"),
  getStats:      () => api.get("/api/referral/stats"),
  applyCode:     (code: string) => api.post("/api/referral/apply", { code }),
  redeemSession: () => api.post("/api/referral/redeem-session"),
};

export const cashHoldings = {
  list:   () => api.get("/api/cash-holdings"),
  summary: () => api.get("/api/cash-holdings/summary"),
  add:    (amount: number, instrument: string, currency: string, label?: string, ratePct?: number | null, clientId?: string) =>
    api.post("/api/cash-holdings", { amount, instrument, currency, label, rate_pct: ratePct ?? null, client_id: clientId ?? null }),
  update: (id: string, body: { amount?: number; instrument?: string; currency?: string; label?: string; rate_pct?: number | null }) =>
    api.put(`/api/cash-holdings/${id}`, body),
  remove: (id: string) => api.delete(`/api/cash-holdings/${id}`),
};

export const dividends = {
  getIncome: () => api.get("/api/dividends/income"),
};

export const support = {
  chat:         (message: string, history: {role:string;content:string}[]) =>
    fetch(`${BASE_URL}/api/support/chat`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history }),
    }),
  createTicket: (subject: string, message: string) => api.post("/api/support/ticket", { subject, message }),
  getTickets:   () => api.get("/api/support/tickets"),
};

export const sync = {
  getPortfolio: (portfolioId?: string) =>
    api.get("/api/sync/portfolio", { params: portfolioId ? { portfolio_id: portfolioId } : undefined }),
  pushPortfolio: (positions: unknown[], currency?: string, portfolioId?: string, portfolioName?: string) =>
    api.post("/api/sync/portfolio", {
      positions,
      currency: currency ?? "USD",
      ...(portfolioId ? { portfolio_id: portfolioId, portfolio_name: portfolioName ?? "Mi portafolio" } : {}),
    }),
  getAllPortfolios: () => api.get("/api/sync/portfolios"),
  createPortfolio: (name: string) => api.post("/api/sync/portfolios", { name }),
  renamePortfolio: (portfolioId: string, name: string) => api.put(`/api/sync/portfolios/${portfolioId}`, { name }),
  deletePortfolio: (portfolioId: string) => api.delete(`/api/sync/portfolios/${portfolioId}`),
  getAll: () => api.get("/api/sync/all"),
  pushTheme: (theme: "dark" | "light") => api.post("/api/sync/theme", { theme }),
  pushLanguage: (language: "es" | "en") => api.post("/api/sync/language", { language }),
  getLanguage: () => api.get("/api/sync/language"),
  pushPortfolioViewMode: (mode: "basic" | "advanced") => api.post("/api/sync/portfolio-view-mode", { mode }),
  pushWatchlistViewMode: (mode: "basic" | "advanced") => api.post("/api/sync/watchlist-view-mode", { mode }),
  // Fase 4, Incremento 1 — the "Nivel de Detalle" preference (Principiante/
  // Intermedio/Avanzado/Profesional), deliberately separate from the
  // basic/advanced view-mode toggles above (see src/lib/detailLevel.ts).
  pushDetailLevel: (level: DetailLevel) => api.post("/api/sync/detail-level", { level }),
  // Fase 4, Incremento 12 (Personalización, Parte L) — partial update,
  // omit a key entirely to leave it untouched server-side.
  pushPersonalization: (patch: {
    required_return_pct?: number | null; min_margin_of_safety_pct?: number | null;
    preferred_discount_rate_method?: string; favorite_metrics?: string[]; dashboard_section_order?: string[];
  }) => api.post("/api/sync/personalization", patch),
  pushChecklistDone: () => api.post("/api/sync/checklist-done"),
  pushMaturity: (score: number, history: unknown[]) =>
    api.post("/api/sync/maturity", { score, history }),
  pushNavOrder: (order: string[]) => api.post("/api/sync/nav-order", { order }),
  getNavOrder: () => api.get("/api/sync/nav-order"),
  pushWatchlistOrder: (order: string[]) => api.post("/api/sync/watchlist-order", { order }),
  pushBehavioralRisk: (score: number) => api.post("/api/sync/behavioral-risk", { score }),
};

export const explain = {
  // 45s, not 25s: the backend chains a Haiku text call THEN an ElevenLabs
  // TTS call that alone has a 30s timeout server-side (voice_service.py) —
  // a 25s client timeout could abort while the backend was still on track
  // to succeed, showing "no pudimos generar la explicación" for a request
  // that would have come back fine a few seconds later. Confirmed as the
  // likely cause of intermittent "no se escucha" reports on the 4 screens
  // with ExplainButton (Diego, 2026-08-21).
  explain: (screen: string, context: Record<string, unknown>, lang?: string, textOnly?: boolean) =>
    api.post("/api/explain", { screen, context, lang, text_only: textOnly }, { timeout: 45000 }),
};

export const wrapped = {
  notifyMe: () => api.post("/api/wrapped/notify-me"),
  getNotifyStatus: () => api.get("/api/wrapped/notify-me"),
};

export const notifications = {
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

export const billing = {
  // Uso extra (usage-based overage) — see backend app/services/usage_overage.py.
  getUsage: () => api.get<UsageSummary>("/api/billing/usage"),
  setOverage: (enabled: boolean, capBlocks?: number) =>
    api.post<UsageSummary>("/api/billing/usage/overage", { enabled, cap_blocks: capBlocks ?? null }),
  getStatus: () => api.get("/api/billing/status"),
  // Currency this user will actually be charged in (MXN for Mexico when configured) + real amounts.
  getPricing: () => api.get<{ currency: string; adaptive?: boolean; monthly?: number; yearly?: number; duo_monthly?: number; duo_yearly?: number }>("/api/billing/pricing"),
  createCheckout: (plan: "monthly" | "yearly" = "monthly") =>
    api.post("/api/billing/create-checkout", { plan }),
  // `currency` = what the paywall displayed, so the charge always matches it.
  // `trial` = card-on-file 30-day trial (nothing charged until it ends) —
  // see onboarding's plan step. Response's `mode` is "setup" when trial is
  // true (confirm with stripe.confirmSetup) or "payment" otherwise.
  createEmbeddedSubscription: (plan: "monthly" | "yearly" = "monthly", currency?: "usd" | "mxn", trial?: boolean) =>
    api.post<{ client_secret: string; subscription_id: string; mode: "payment" | "setup" }>(
      "/api/billing/create-embedded-subscription",
      { plan, ...(currency ? { currency } : {}), ...(trial ? { trial: true } : {}) },
    ),
  // Adaptive Pricing checkout (Checkout Session, ui_mode="elements"); 404 when the feature is off.
  createAdaptiveCheckout: (plan: "monthly" | "yearly" = "monthly") =>
    api.post<{ client_secret: string; session_id: string }>("/api/billing/create-adaptive-checkout", { plan }),
  // Asks Stripe directly whether this user has an active subscription and activates Premium — safety net for a missed webhook.
  syncSubscription: () => api.post<{ premium: boolean }>("/api/billing/sync-subscription"),
  createPortalSession: () => api.post("/api/billing/create-portal-session"),
  getSubscriptionDetails: () => api.get("/api/billing/subscription-details"),
  cancelSubscription: () => api.post("/api/billing/cancel-subscription"),
  resumeSubscription: () => api.post("/api/billing/resume-subscription"),
  brokerCallCheckout: () => api.post("/api/billing/broker-call-checkout"),
  createEmbeddedBrokerCall: (currency?: "usd" | "mxn") =>
    api.post("/api/billing/create-embedded-broker-call", currency ? { currency } : {}),
  brokerOfferSeen: () => api.post("/api/billing/broker-offer-seen"),
  duoSetup: (secondary_email: string) => api.post("/api/billing/duo-setup", { secondary_email }),
  getDuoPartner: () => api.get("/api/billing/duo-partner"),
  getDuoInvite: () => api.get("/api/billing/duo-invite"),
  acceptDuoInvite: () => api.post("/api/billing/duo-accept"),
  declineDuoInvite: () => api.post("/api/billing/duo-decline"),
};

export const upsells = {
  checkout: (offer: string, variant: string, trigger_source: string, extra?: Record<string, unknown>) =>
    api.post("/api/upsells/checkout", { offer, variant, trigger_source, ...extra }),
  // Adaptive Pricing (Checkout Session) for Duo and 1:1 sessions; 404 when not offered for that product.
  checkoutAdaptive: (offer: string, variant: string, trigger_source: string, extra?: Record<string, unknown>) =>
    api.post<{ client_secret: string; session_id: string }>("/api/upsells/checkout-adaptive", { offer, variant, trigger_source, ...extra }),
  checkoutEmbedded: (offer: string, variant: string, trigger_source: string, extra?: Record<string, unknown>) =>
    api.post("/api/upsells/checkout-embedded", { offer, variant, trigger_source, ...extra }),
  verify1on1Payment: (idOrParams: string | { stripeSessionId?: string; paymentIntentId?: string }) =>
    api.post("/api/upsells/verify-1on1-payment", typeof idOrParams === "string"
      ? { stripe_session_id: idOrParams }
      : { stripe_session_id: idOrParams.stripeSessionId, payment_intent_id: idOrParams.paymentIntentId }),
  redeem1on1Session: () => api.post("/api/upsells/redeem-1on1-session"),
};

// Fase 3's Investment Research Engine (backend/app/api/routes/research_engine.py)
// — targets `/api/research-engine/...`.
export const researchEngineApi = {
  getDossier: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/dossier`, { params: { lang }, timeout: 30000 }),
  getBusinessUnderstanding: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/business-understanding`, { params: { lang } }),
  getCompetitiveIntelligence: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/competitive-intelligence`, { params: { lang } }),
  getIndustryIntelligence: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/industry-intelligence`, { params: { lang } }),
  getManagementIntelligence: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/management-intelligence`, { params: { lang } }),
  getTimeline: (ticker: string, limit = 100) =>
    api.get(`/api/research-engine/company/${ticker}/timeline`, { params: { limit } }),
  getThesisDraft: (ticker: string) =>
    api.get(`/api/research-engine/company/${ticker}/thesis/draft`),
  refreshThesisDraft: (ticker: string, lang?: string) =>
    api.post(`/api/research-engine/company/${ticker}/thesis/draft/refresh`, {}, { params: { lang }, timeout: 30000 }),
  forkThesis: (ticker: string) =>
    api.post(`/api/research-engine/company/${ticker}/thesis/fork`, {}),
  getMyThesis: (ticker: string) =>
    api.get(`/api/research-engine/company/${ticker}/thesis/mine`),
  // Fase 4, Incremento 11 — manual create/edit of the user's own thesis
  // (always a new version, never overwrites — same rule as fork/review).
  saveMyThesis: (ticker: string, body: {
    thesis_summary: string; strengths?: string[]; critical_variables?: string[];
    key_risks?: string[]; invalidation_events?: string[];
  }) => api.post(`/api/research-engine/company/${ticker}/thesis/mine`, body),
  // Every ticker the user has a current personal thesis for — powers the
  // Investment Journal page's "your theses" list.
  getAllMyTheses: () => api.get("/api/research-engine/theses/mine"),
  // Fase 4, Incremento 6 — every real version of the user's own thesis.
  getThesisHistory: (ticker: string) =>
    api.get(`/api/research-engine/company/${ticker}/thesis/history`),
  reviewThesis: (ticker: string, lang?: string) =>
    api.post(`/api/research-engine/company/${ticker}/thesis/review`, {}, { params: { lang }, timeout: 30000 }),
  // Fase 3 (Financial Intelligence Graph) — Thesis vs. Reality, read-only
  // (never creates a new thesis version; "Revisar" above is the one
  // action that does). See docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3A.md.
  getThesisVsReality: (ticker: string, lang?: string) =>
    api.get<ThesisVsReality>(`/api/research-engine/company/${ticker}/thesis-vs-reality`, { params: { lang }, timeout: 30000 }),
  getMemo: (ticker: string, lang?: string) =>
    api.get(`/api/research-engine/company/${ticker}/memo`, { params: { lang }, timeout: 30000 }),
  getBenchmark: () => api.get("/api/research-engine/benchmark"),
};

// Fase 3 — Thesis vs. Reality response shape (three bands, never fused
// into one score — see backend's thesis_vs_reality_service.py).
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

// Fase 4, Incremento 8 (Investment Checklist, Parte H) — the user's
// personalized checklist + per-ticker checked state + "Invertible" mark.
export const checklistApi = {
  getItems: () => api.get("/api/checklist/items"),
  addItem: (label: string) => api.post("/api/checklist/items", { label }),
  removeItem: (itemKey: string) => api.delete(`/api/checklist/items/${itemKey}`),
  getForTicker: (ticker: string) => api.get(`/api/checklist/${ticker}`),
  toggleItem: (ticker: string, itemKey: string, checked: boolean) =>
    api.post(`/api/checklist/${ticker}/${itemKey}`, { checked }),
  setInvestable: (ticker: string, marked: boolean) =>
    api.post(`/api/checklist/${ticker}/investable`, { marked }),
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

// Distinct from `notifications.getMorningBrief` (the dismissible home-
// screen teaser card, /api/notifications/morning-brief) — this is
// Diego's richer Aug 16 spec: portfolio+S&P, top mover, news, today's
// events, reached via its own 9:15am ET push + full flashcard screen.
export const morningBriefFullApi = {
  get: (timeout?: number) => api.get("/api/morning-brief", timeout ? { timeout } : undefined),
};

export const smartAlertsApi = {
  getTeaser: () => api.get("/api/smart-alerts/teaser"),
};

export const feedbackApi = {
  status: () => api.get("/api/feedback/status"),
  seen:   () => api.post("/api/feedback/seen"),
  submit: (rating: number, message?: string) =>
    api.post("/api/feedback/submit", { rating, message }),
};

export const paperApi = {
  getLeaderboard: () => api.get("/api/paper/leaderboard"),
  setAlias: (alias: string) => api.post("/api/paper/alias", { alias }),
  syncState: (cash: number, positions: unknown[], trades: unknown[], freeTradeMonth?: string | null, freeTradeCount?: number) =>
    api.post("/api/sync/paper", { cash, positions, trades, freeTradeMonth: freeTradeMonth ?? null, freeTradeCount: freeTradeCount ?? 0 }),
  analyze: (positions: unknown[], trades: unknown[], totalReturnPct: number, cash: number, portfolioValue: number, lang?: string) =>
    api.post("/api/paper/analyze", { positions, trades, total_return_pct: totalReturnPct, cash, portfolio_value: portfolioValue, lang }),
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
  // 45s — on a cache miss this chains a Perplexity web search (backend
  // budgets it up to 35s) + a Sonnet call; every other heavy AI-backed
  // call in this file sets an explicit timeout, this one didn't (Diego,
  // 2026-09-09 perf audit) — with none, a slow backend path just hangs
  // client-side with no fail-fast escape hatch.
  getAnalysis: (symbol: string, shares = 0, avgCost = 0, lang?: string) =>
    api.get(`/api/earnings/analysis/${symbol}`, { params: { shares, avg_cost: avgCost, lang }, timeout: 45000 }),
  getRecentReporters: (symbols: string[]) =>
    api.get("/api/earnings/recent-reporters", { params: { symbols: symbols.join(",") } }),
  // Explicit timeout — this had none before, so a hung request (network
  // blip, a slow/stuck backend response) could leave the calendar's macro
  // fetch pending indefinitely instead of failing fast into the retry
  // logic that reads this call (WatchlistEarningsCalendar.fetchMacroEvents,
  // 2026-08-25: "a veces aparecen y a veces desaparecen").
  getMacroCalendar: (daysAhead = 45, lang?: string, daysBehind = 3) =>
    api.get("/api/earnings/calendar/macro", { params: { days_ahead: daysAhead, lang, days_behind: daysBehind }, timeout: 15000 }),
  getMacroImpact: (eventId: string, lang?: string) =>
    api.get(`/api/earnings/calendar/macro/${eventId}/impact`, { params: { lang } }),
};

export const screenerApi = {
  screen: (sector: string | null, query: string) =>
    api.post("/api/market/screener", { sector, query }),
  // Diego, 2026-09-23: "necesito que abra en máximo 10 segundos" — the
  // caller controls the timeout so it can try a short, budget-respecting
  // attempt first (WeeklyScreenerCard.tsx) and fall back to a longer
  // best-effort background attempt without ever blocking the UI past 10s.
  // Was a flat 25s that alone could blow the whole budget on a cache miss.
  getWeekly: (existingTickers: string[] = [], timeoutMs = 25000) =>
    api.get("/api/market/screener/weekly", { params: { tickers: existingTickers.join(",") }, timeout: timeoutMs }),
  getUndervalued: (sector?: string, limit = 10, lang?: string, browse?: boolean) =>
    api.get("/api/market/screener/undervalued", { params: { sector, limit, lang, browse } }),
  // Diego, 2026-09-24: "el único" Screener Semanal — the real, DCF-backed,
  // per-user picks (same engine + same 5 tickers as the Sunday "Nuvos
  // Radar detectó..." push), not the AI-narrative getWeekly() above.
  getWeeklyOpportunities: (lang?: string) =>
    api.get("/api/market/screener/weekly-opportunities", { params: { lang } }),
  // Full sector directory (every company, no margin-of-safety filter) —
  // separate from getUndervalued, which stays scoped to real opportunities.
  // Diego, 2026-09-09: a cold sector's live scan (up to ~170 tickers) used
  // to run inline here and reliably exceeded Railway's own edge-proxy
  // timeout for the biggest sectors — now dispatched as a real background
  // task server-side (see the route), so THIS call always returns fast:
  // either the real cached results, or `{building: true}` immediately,
  // which the page (subvaluadas/page.tsx) polls on its own timer. No
  // reason for a long timeout anymore.
  getSectorRoster: (sector: string) =>
    api.get("/api/market/screener/sector-roster", { params: { sector }, timeout: 20000 }),
  // Fase 13 P0 (seguridad multiusuario, 2026-12-14; endurecido contra
  // carreras, ronda 2, mismo día): quick-analysis is the ONE real event
  // that increments the backend's weekly VI-search counter (see
  // screener.py's _check_and_increment_vi_search_limit — company-
  // diagnostic itself only ever READS that counter, never increments
  // it). Confirmed in screener.py's quick_analysis handler (line
  // ~2938): the increment happens BEFORE ticker resolution and the
  // real analysis computation — so the counter can advance on the
  // SERVER even when THIS call ultimately fails on the client (timeout,
  // a later 404/500, a dropped connection). `.finally()`, not `.then()`,
  // so a failed call still invalidates — under-invalidating would show
  // the wrong access level, which is worse than one extra fetch.
  quickAnalysis: (query: string, lang?: string, isDefaultView?: boolean) =>
    api.get("/api/market/screener/quick-analysis", { params: { query, lang, is_default_view: isDefaultView }, timeout: 25000 })
      .finally(() => clearAllCachedCompanyDiagnostics()),
  // No-auth counterpart for guests (see the backend route's own docstring)
  // — same real data, same 3/week rule, keyed by an anonymous guest_id
  // instead of a session.
  quickAnalysisPublic: (query: string, guestId: string, lang?: string, isDefaultView?: boolean) =>
    api.get("/api/market/screener/quick-analysis/public", { params: { query, guest_id: guestId, lang, is_default_view: isDefaultView }, timeout: 25000 })
      .finally(() => clearAllCachedCompanyDiagnostics()),
  nifDashboard: (query: string, lang?: string) =>
    api.get("/api/market/screener/nif-dashboard", { params: { query, lang }, timeout: 25000 }),
  // 100s (bumped from 75s, 2026-10-19 — confirmed live AAPL still 404'd
  // at 75s: company_diagnostic_service.py's OWN peer fan-out
  // (_competitor_comparison/_sector_comparison) had no time budget of its
  // own, independent of fundamental_analysis_service.py's 2026-10-17 fix,
  // so two full backend retries could still approach ~90s in the worst
  // case. Both now have their own hard budgets too (company_diagnostic_
  // service.py's _DIAG_TIME_BUDGET_POOL), which fixes the common case;
  // this wider margin covers the rest.
  // getWithRetry (not plain api.get), 2026-12-01 P0 availability audit: a
  // transient 5xx/dropped-connection on this call (a Railway redeploy swap,
  // a momentary network blip) previously surfaced immediately as "No se
  // pudo cargar el diagnóstico financiero real" on Radar's Resumen screen
  // (confirmed live for MSFT — a long-published, fully-valid ticker, so the
  // data itself was never the problem). This is read-only and idempotent,
  // same contract getWithRetry already serves for chat/market reads — a real
  // 4xx (404 no profile, 422 ETF, 400 blank query) still passes straight
  // through with no delay, only an undefined status/408/5xx gets retried.
  companyDiagnostic: (query: string, lang?: string) =>
    getWithRetry("/api/market/screener/company-diagnostic", { params: { query, lang }, timeout: 100000 }),
  // No-auth counterpart for guests, same real data as companyDiagnostic.
  companyDiagnosticPublic: (query: string, guestId: string, lang?: string) =>
    getWithRetry("/api/market/screener/company-diagnostic/public", { params: { query, guest_id: guestId, lang }, timeout: 100000 }),
  getValuationBacktest: () => api.get("/api/market/screener/valuation-backtest"),
};

// Public, unauthenticated read of a ticker's editorial (qualitative) content —
// backend/app/api/routes/qualitative_content.py's GET /{ticker}. Returns ONLY
// published+is_current rows, or null (never an error) when none exists yet —
// the real production path for Nuvos Radar's "Resumen" screen. Draft/reviewed
// content is never reachable this way by design (see that route's own
// docstring) — a dev-only local-preview mechanism is used instead for
// reviewing not-yet-published drafts.
export const qualitativeContentApi = {
  // P0, 2026-11-30 (Radar availability audit): this call had NO timeout —
  // the shared `api` instance sets none by default, so a hang anywhere on
  // this read (a stuck Supabase query, a slow cold start) never settled
  // the promise at all. The 6 editorial Radar pages gate their whole
  // fallback decision on this call's .finally() (`contentLoading`), so an
  // unsettled promise here left the page spinning forever even once the
  // financial-diagnostic call had already failed or degraded — neither
  // Etapa B's reject-handling nor its degraded-handling fallback could ever
  // run, because contentLoading never flipped to false. 20s matches this
  // codebase's existing convention for a single lightweight read (see
  // etf.getOverview/preview above).
  // getWithRetry (not plain api.get), 2026-12-02: a single transient 5xx/
  // dropped-connection here used to permanently settle useRadarJourneyQualifies
  // to `false` with no second attempt — a published ticker (one of the 63)
  // could silently fall back to the old diagnostic screen for an entire
  // visit over nothing but a network blip. Same contract as companyDiagnostic's
  // own retry fix earlier this session: undefined status/408/5xx retries with
  // backoff, a real 4xx passes straight through.
  //
  // GOOG (Alphabet Class C) read-alias to GOOGL, 2026-12-08: Alphabet Inc.
  // is one issuer with two share classes; its business model, industry,
  // leadership, risks and investment-thesis-template content is the SAME
  // real, already-published research regardless of which class someone is
  // looking at — Diego: "no dupliques artificialmente el análisis de
  // Alphabet como si fueran dos negocios diferentes." `company_qualitative_
  // content` has zero rows for GOOG (confirmed in the 2026-12-08 audit) and
  // this phase explicitly does not authorize a Supabase write to create
  // one, so instead of GOOG silently falling back to the old single-
  // diagnostic screen for lack of content, this read-only alias serves it
  // GOOGL's real, real-provenance, already-published row. Scoped to this
  // ONE read call only — never touches market data, pricing, review/
  // publish, or admin-latest below, all of which stay strictly per-ticker.
  get: (ticker: string) =>
    getWithRetry(`/api/qualitative-content/${encodeURIComponent(ticker === "GOOG" ? "GOOGL" : ticker)}`, { timeout: 20000 }),
  // Admin-gated (backend re-checks the admin allowlist on every call — these
  // functions grant nothing by themselves). Using the shared `api` client
  // (not a raw fetch) matters here: it carries the same httpOnly session
  // cookie and, critically, its 401 interceptor transparently refreshes an
  // expired access token and retries — a raw `fetch('/api/...', {credentials:
  // 'include'})` from the console sends whatever cookie exists right now
  // with no refresh attempt, so a session that's merely due for a silent
  // refresh looks identical to "not logged in" (empty/expired token →
  // backend's "Invalid token format").
  review: (ticker: string, version: number) => api.post("/api/qualitative-content/review", { ticker, version }),
  publish: (ticker: string, version: number) => api.post("/api/qualitative-content/publish", { ticker, version }),
  // Admin-only: the latest version for a ticker regardless of status (draft/
  // reviewed/published) — lets /admin/qualitative-review show the real
  // content before approving it. Never cached, never published+current-only.
  adminLatest: (ticker: string) => api.get(`/api/qualitative-content/${encodeURIComponent(ticker)}/admin-latest`),
  // Admin-only CEO photo tool (2026-12-29): manual upload, never automated
  // scraping — the admin verifies the photo themself before it ever
  // reaches Supabase, so draft->reviewed->published happens in one call.
  missingCeoPhotos: () => api.get("/api/qualitative-content/ceo-photos/missing"),
  uploadCeoPhoto: (ticker: string, imageBase64: string, sourceUrl?: string, notes?: string) =>
    api.post("/api/qualitative-content/ceo-photos", { ticker, image_base64: imageBase64, source_url: sourceUrl, notes }),
};

// Nuvos Radar 2.0, Fase 7 "Mi tesis" — private, authenticated persistence
// (backend/app/api/routes/radar_thesis.py, migration 127, NOT applied to
// real Supabase yet). user_id is never sent here — the backend derives it
// from the real session cookie (get_current_user_id), same `api` client
// (not raw fetch) as qualitativeContentApi, for the same refresh-on-401
// reason documented above.
export const radarThesisApi = {
  get: (ticker: string) => api.get(`/api/radar/thesis/${encodeURIComponent(ticker)}`),
  save: (ticker: string, answers: object) =>
    api.put(`/api/radar/thesis/${encodeURIComponent(ticker)}`, answers),
};

// Nuvos Radar Reports — export a company's Radar analysis as Excel/
// PowerPoint/Google Sheets (backend/app/api/routes/radar_export.py,
// 2026-12-16). Premium-only; the backend independently re-verifies
// entitlement on every call (never just this button being hidden for
// free users) — same `api` client (cookie auth + 401-refresh) as the
// other authenticated Radar calls above, never a raw fetch.
//
// 2026-12-15, P1 remediation: the thesis now travels only in a POST body
// (prepare), never a query string — prepare returns a short-lived,
// single-use opaque token that download() then redeems.
//
// 2026-12-16, follow-up audit: the token itself used to go in the
// download URL's path, which still landed in plaintext in gunicorn/
// uvicorn's own default access logs (confirmed with a live repro — a
// path segment is no safer than a query string for that). It now
// travels in the `X-Radar-Download-Token` header instead, against a
// static /download route with nothing sensitive left to log.
async function _prepareAndDownload(
  ticker: string,
  format: "xlsx" | "pptx",
  lang: string,
  thesis?: { summary?: string; answers?: object } | null,
) {
  const prep = await api.post(`/api/radar/export/${encodeURIComponent(ticker)}/prepare`, {
    format, lang, thesis: thesis ?? null,
  });
  const token = prep.data.download_token as string;
  return api.get(`/api/radar/export/download`, {
    headers: { "X-Radar-Download-Token": token },
    responseType: "blob", timeout: 45000,
  });
}

export const radarExportApi = {
  xlsx: (ticker: string, lang: string, thesis?: { summary?: string; answers?: object } | null) =>
    _prepareAndDownload(ticker, "xlsx", lang, thesis),
  pptx: (ticker: string, lang: string, thesis?: { summary?: string; answers?: object } | null) =>
    _prepareAndDownload(ticker, "pptx", lang, thesis),
  googleStatus: () => api.get("/api/radar/export/google/status"),
  googleOauthStartUrl: (ticker: string, lang: string) =>
    api.get("/api/radar/export/google/oauth/start", { params: { ticker, lang } }),
};

// Perfil — rendimientos anuales del usuario (backend/app/api/routes/
// annual_returns.py, migration 131, applied 2026-12-15).
// user_id is never sent here — derived server-side from the session.
export const annualReturnsApi = {
  list: () => api.get("/api/annual-returns"),
  save: (year: number, return_pct: number, note?: string | null) =>
    api.put(`/api/annual-returns/${year}`, { return_pct, note: note ?? null }),
  remove: (year: number) => api.delete(`/api/annual-returns/${year}`),
};

export const simulateApi = {
  whatIf: (
    scenarioType: string,
    scenarioParams: Record<string, unknown>,
    portfolio: unknown[]
  ) => api.post("/api/simulate", { scenario_type: scenarioType, scenario_params: scenarioParams, portfolio }),
};

export const decisionsApi = {
  log: (decision: Record<string, unknown>) => api.post("/api/decisions/log", decision),
  getAll: (limit = 50) => api.get("/api/decisions", { params: { limit } }),
  getBiases: () => api.get("/api/decisions/biases"),
  deleteOne: (id: string) => api.delete(`/api/decisions/${id}`),
  deleteAll: () => api.delete("/api/decisions"),
};

export const graphApi = {
  // `before` (an ISO timestamp, from a previous response's next_cursor)
  // pages further back in time past the first `limit` events — added
  // 2026-09-08 (pre-launch audit): a long-tenured user with more than
  // `limit` events used to permanently lose access to their older history.
  getCompanyTimeline: (ticker: string, limit = 100, before?: string) =>
    api.get(`/api/graph/company/${ticker}`, { params: { limit, ...(before ? { before } : {}) } }),
  getThenNow: (ticker: string) => api.get(`/api/graph/company/${ticker}/then-now`),
  getGlobalTimeline: (limit = 100, before?: string) =>
    api.get("/api/graph/timeline", { params: { limit, ...(before ? { before } : {}) } }),
  getMetrics: () => api.get("/api/graph/metrics"),
};

// Nuvos Vault — Financial Intelligence Graph, Fase 2B (see
// docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE2A.md for the backend
// contract this wraps). `q`/`ticker`/`itemType` filter in the backend,
// not here — same convention as watchlist/graphApi above.
export type VaultItemType = "analysis" | "note" | "thesis" | "earnings_summary" | "upload" | "bookmark";

export interface VaultEntityRef { type: "ticker"; value: string; }

export interface VaultItem {
  id: string;
  item_type: VaultItemType;
  ticker: string | null;
  title: string;
  body: string | null;
  source: "user" | "ai";
  file_url: string | null;
  metadata: Record<string, unknown>;
  entity_refs: VaultEntityRef[];
  created_at: string;
  updated_at?: string;
}

export const libraryApi = {
  list: (params: { ticker?: string; item_type?: string; q?: string; limit?: number; offset?: number }) =>
    api.get<{ items: VaultItem[]; total: number; limit: number; offset: number }>("/api/library", { params }),
  facets: () =>
    api.get<{ item_types: { value: string; count: number }[]; tickers: { value: string; count: number }[] }>(
      "/api/library/facets",
    ),
  get: (itemId: string) => api.get<VaultItem>(`/api/library/${encodeURIComponent(itemId)}`),
  create: (body: {
    item_type: VaultItemType; title: string; body?: string | null; ticker?: string | null;
    entity_refs?: VaultEntityRef[];
  }) => api.post<{ id: string }>("/api/library", body),
  update: (itemId: string, patch: { title?: string; body?: string | null; entity_refs?: VaultEntityRef[] }) =>
    api.patch(`/api/library/${encodeURIComponent(itemId)}`, patch),
  remove: (itemId: string) => api.delete(`/api/library/${encodeURIComponent(itemId)}`),
};

// Nuvos Vault — Fase 2D: relations (vault_links). A link's `to_ref` is a
// bare thesis-version or goal UUID on the backend; `target`/`item` below
// are the resolved, read-only summaries the backend attaches so a UI never
// has to do a second round-trip to show something human-readable.
export interface VaultLinkTarget {
  id: string;
  // thesis_version fields:
  ticker?: string;
  version?: number;
  thesis_summary?: string;
  is_current?: boolean;
  // goal fields:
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
  item: { id: string; title: string; item_type: VaultItemType; ticker: string | null } | null;
}

export const vaultLinksApi = {
  create: (body: { from_item_id: string; to_type: "thesis_version" | "goal"; to_ref: string }) =>
    api.post("/api/vault-links", body),
  listByItem: (itemId: string) =>
    api.get<{ links: VaultLink[] }>(`/api/vault-links/by-item/${encodeURIComponent(itemId)}`),
  listByTarget: (toType: "thesis_version" | "goal", toRef: string) =>
    api.get<{ links: VaultLinkReverseItem[] }>("/api/vault-links/by-target", {
      params: { to_type: toType, to_ref: toRef },
    }),
  remove: (linkId: string) => api.delete(`/api/vault-links/${encodeURIComponent(linkId)}`),
};

// Structured financial goals (backend/app/api/routes/profile_financial.py)
// — Web never had a client for these; needed here so the Vault's "link to
// a goal" picker has real goals to list, not a hardcoded placeholder.
export interface FinancialGoal {
  id: string;
  goal_type: string;
  label: string | null;
  target_usd: number | null;
  target_date: string | null;
  is_primary: boolean;
}

export const financialProfileApi = {
  getGoals: () => api.get<{ goals: FinancialGoal[] }>("/api/profile/financial/goals"),
};

// ───────────────────────────────────────────────────────────────────────
// Nuvos Vault — Fase D.1. Every field below mirrors backend/app/api/
// routes/vault.py and its 4 service modules (vault_overview_service.py,
// vault_events_service.py, vault_research_service.py,
// vault_connections_service.py) EXACTLY as read from that code — nothing
// here is inferred from a frontend need. See
// docs/NUVOS_VAULT_FASE_C_BACKEND_API_COMPLETION_REPORT.md and
// docs/NUVOS_VAULT_FASE_C1_API_INTEGRITY_VALIDATION_REPORT.md for the
// full backend contract and the reasoning behind each shape (the
// items/available split, the compound cursor, personal-vs-global
// separation in Research, the entity/links shape in Connections).
//
// `source_module` tags on Overview sections.

/** A single claim inside a thesis's strengths/critical_variables/
 * key_risks/invalidation_events — mirrors backend's EvidenceTaggedClaim
 * dataclass (app/services/research/claim_schema.py) exactly. Already has
 * a near-identical sibling type below (ThesisVsRealityClaim) for a
 * different endpoint; kept separate since that one's `source`/`kind` are
 * required strings while this backend dataclass makes `source`/
 * `source_date` optional. */
export interface VaultEvidenceClaim {
  text: string;
  kind: "fact" | "inference" | "ai_opinion";
  source?: string | null;
  source_date?: string | null;
  confidence: "low" | "medium" | "high";
}

/** vault_events table row (migration 135), as returned by both
 * GET /api/vault/timeline and Overview's recent_activity section —
 * always the full row (`select("*")` on the backend). */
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

/** user_investment_theses row (personal, versioned thesis) — full row. */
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

/** research_thesis_drafts row — GLOBAL (Nuvos's own, not owned by any
 * user; no user_id column exists on this table). Never attribute this
 * to a specific user in the UI. */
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
 * VaultNuvosThesisDraft above; this table has no user_id column. */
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

/** investment_decisions row — full row, as returned by both
 * GET /api/vault/decisions and Overview's recent_decisions section. */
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

/** Overview's saved_items section — a deliberately narrow projection of
 * library_items (not the full VaultItem shape libraryApi uses), exactly
 * matching vault_overview_service._recent_saved_items's own `select`. */
export interface VaultOverviewSavedItem {
  id: string;
  item_type: VaultItemType;
  ticker: string | null;
  title: string;
  is_favorite: boolean;
  created_at: string;
}

/** Overview's financial_goals section — narrow projection of
 * user_financial_goals, matching vault_overview_service.
 * _recent_financial_goals's own `select`. */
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
 * empty). See UnavailableState vs. EmptyState in components/ui/. */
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
  /** Opaque compound cursor ("<occurred_at>|<id>") — pass straight back
   * as `before` on the next call. null means there is nothing more. */
  next_cursor: string | null;
}

/** GET /api/vault/research with no `ticker` — every ticker with a
 * current personal thesis. */
export interface VaultResearchOverviewResponse {
  theses: VaultUserThesis[];
}

/** GET /api/vault/research?ticker=... — personal (my_thesis/
 * thesis_history/saved_documents) kept under separate keys from global
 * (nuvos_draft/valuation) — never merge or re-label one as the other. */
export interface VaultResearchDetailResponse {
  ticker: string;
  my_thesis: VaultUserThesis | null;
  thesis_history: VaultUserThesis[];
  /** True total version count — may exceed thesis_history.length, which
   * the backend caps at 20; this is the honest count via a real DB
   * COUNT, not thesis_history.length. */
  thesis_history_total: number;
  nuvos_draft: VaultNuvosThesisDraft | null;
  valuation: VaultCompanyValuation | null;
  saved_documents: VaultItem[];
}

export interface VaultDecisionsResponse {
  decisions: VaultDecision[];
  next_cursor: string | null;
}

/** Exactly vault_connections_service.ALLOWED_ENTITY_TYPES — passing
 * anything else gets a real 400 from the backend, never a silent empty
 * result. */
export type VaultConnectionEntityType = "library_item" | "thesis_version" | "goal" | "investment_decision";

export interface VaultConnectionLibraryItemEntity {
  id: string; item_type: VaultItemType; ticker: string | null; title: string; created_at: string;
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
  /** null covers BOTH "doesn't exist" and "belongs to another user" —
   * indistinguishably, by backend design (vault_connections_service's
   * own docstring). Never treat null as an error. */
  entity: VaultConnectionEntity | null;
  /** Shape depends on entity_type: library_item -> VaultLink[] (via
   * vault_links_service.list_links_for_item); thesis_version/goal ->
   * VaultLinkReverseItem[] (via list_links_for_target);
   * investment_decision -> always [] (no modeled relation — never
   * fabricate one). Reuses the exact types vaultLinksApi already
   * defines above, since these are the same backend resolver functions. */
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

export const watchlist = {
  get: () => api.get("/api/watchlist"),
  add: (ticker: string, name?: string) => api.post("/api/watchlist", { ticker, name }),
  remove: (ticker: string) => api.delete(`/api/watchlist/${encodeURIComponent(ticker)}`),
  // Fase 4, Incremento 9 (Watchlist Inteligente, Parte I) — cache-only,
  // Premium-gated batch read; never triggers a fresh valuation/quality run.
  getBatchScores: (tickers: string[], lang?: string) =>
    api.post("/api/watchlist/batch-scores", { tickers }, { params: { lang } }),
};

export const priceAlerts = {
  list: () => api.get("/api/price-alerts"),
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
  remove: (ticker: string) => api.delete(`/api/price-alerts/${encodeURIComponent(ticker)}`),
};

export const brokerageApi = {
  // Plaid
  createLinkToken: () => api.post("/api/brokerage/plaid/link-token"),
  exchangePlaidToken: (public_token: string, institution_id: string, institution_name: string) =>
    api.post("/api/brokerage/plaid/exchange", { public_token, institution_id, institution_name }),
  getPlaidHoldings: () => api.get("/api/brokerage/plaid/holdings"),

  // IOL
  connectIOL: (username: string, password: string) =>
    api.post("/api/brokerage/iol/connect", { username, password }),
  getIOLHoldings: () => api.get("/api/brokerage/iol/holdings"),

  // IBKR Flex — direct, no Plaid (user's own Flex Query ID + Web Service token)
  connectIBKRFlex: (queryId: string, token: string) =>
    api.post("/api/brokerage/ibkr-flex/connect", { query_id: queryId, token }, { timeout: 30000 }),
  getIBKRFlexHoldings: () => api.get("/api/brokerage/ibkr-flex/holdings", { timeout: 30000 }),

  // Management
  listConnections: () => api.get("/api/brokerage/connections"),
  deleteConnection: (id: string) => api.delete(`/api/brokerage/connections/${id}`),
  syncAll: () => api.post("/api/brokerage/sync"),
};

// Belvo — LatAm open banking (bank accounts first; brokerage sync is
// Phase 2, see /Users/diegoarria/.claude/plans/cosmic-munching-crown.md).
// Separate from brokerageApi above even though both back the same
// BrokerConnectModal — Belvo's widget flow (institutions/widget-token/
// register-link) doesn't map onto Plaid's public_token-exchange shape.
export const belvoApi = {
  listInstitutions: (category: "banking" | "investment" = "banking") =>
    api.get("/api/belvo/institutions", { params: { category } }),
  createWidgetToken: (linkId?: string) =>
    api.post("/api/belvo/widget-token", linkId ? { link_id: linkId } : {}),
  registerLink: (linkId: string, institutionName: string) =>
    api.post("/api/belvo/register-link", { link_id: linkId, institution_name: institutionName }),
  listConnections: () => api.get("/api/belvo/connections"),
  deleteConnection: (id: string) => api.delete(`/api/belvo/connections/${id}`),
};

export const benchmarkApi = {
  getMine: () => api.get("/api/benchmark/me"),
};

// Nuvos ETF — Fase 8C (2026-11-12): free for every authenticated user, no
// admin gate left on the backend (see app/api/routes/etf.py's own module
// docstring) — linked from the sidebar as "Explorar ETFs".
export const etfApi = {
  // Onboarding 2.0 preview (2026-11-15) — no-auth, restricted to a fixed
  // small whitelist server-side (VOO/QQQ/VXUS). Real data, just not a
  // general-purpose public lookup like getOverview below.
  preview: (ticker: string, lang: string = "es") => api.get("/api/etf/preview", { params: { ticker, lang }, timeout: 20000 }),
  getOverview: (ticker: string, lang: string = "es") => api.get(`/api/etf/${ticker}`, { params: { lang }, timeout: 20000 }),
  search: (q: string, limit = 20, offset = 0) => api.get("/api/etf/search", { params: { q, limit, offset } }),
  getCategories: () => api.get("/api/etf/categories"),
  getCards: (tickers: string[], lang: string = "es") => api.get("/api/etf/cards", { params: { tickers: tickers.join(","), lang } }),
  compare: (tickers: string[], lang: string = "es") => api.get("/api/etf/compare", { params: { tickers: tickers.join(","), lang }, timeout: 20000 }),
};

// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab. Strictly read-only and
// stateless — no portfolioId, nothing persisted server-side. The caller
// keeps its hypothetical baskets in local state and resubmits the full
// `positions` list on every edit.
export const portfolioLabApi = {
  analyze: (positions: { ticker: string; weight_pct: number }[]) =>
    api.post("/api/portfolio-lab/analyze", { positions }, { timeout: 25000 }),
};

// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership. Deterministic
// cost simulation only — never persisted, never tied to a real portfolio.
export const etfTotalOwnershipApi = {
  simulate: (tickers: string[], initialCapital: number, monthlyContribution: number, annualReturnPct: number) =>
    api.post("/api/etf/total-ownership/simulate", {
      tickers, initial_capital: initialCapital, monthly_contribution: monthlyContribution, annual_return_pct: annualReturnPct,
    }, { timeout: 20000 }),
};

// Nuvos Plus — Fase 8C (2026-11-12): free for every authenticated user,
// no admin/premium gate on any of these routes (see portfolio_exposure.py's
// own module docstring) — linked from "Mi portafolio" → "Mi distribución" →
// "Antes de invertir".
export const portfolioExposureApi = {
  get: (portfolioId: string = "default") => getWithRetry(`/api/portfolio-exposure/${portfolioId}`, { timeout: 25000 }),
  simulate: (portfolioId: string, ticker: string, amount: number) =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/simulate`, { ticker, amount }, { timeout: 25000 }),
  // Fase 5B/5C — the retrospective historical comparison. POST (not GET):
  // the amount is a financial detail of the user's own simulation, kept
  // out of the URL (access logs, browser history) exactly like /simulate
  // already does. Only the one selected period is requested — never all
  // three at once (BeforeAfterSimulator.tsx fetches on-demand per tab/
  // period change, with its own local cache).
  simulateHistory: (portfolioId: string, ticker: string, amount: number, period: "1y" | "3y" | "5y") =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/simulate-history`, { ticker, amount, period }, { timeout: 30000 }),
  // Fase 6D — Nuvos Pulse: "qué cambió entre dos fotografías verificables
  // de este portafolio". Solo lee snapshots ya persistidos — nunca
  // genera uno nuevo ni consulta FMP. GET simple (sin datos sensibles en
  // el cuerpo, a diferencia de /simulate) con caché corta del lado del
  // servidor; el componente que lo usa aplica su propia invalidación al
  // cambiar de portafolio.
  getPulse: (portfolioId: string = "default", snapshotType: "month_end" | "on_demand" = "month_end") =>
    getWithRetry(`/api/portfolio-exposure/${portfolioId}/pulse`, { params: { snapshot_type: snapshotType }, timeout: 20000 }),
  // Fase 9 — "¿Qué habría pasado si hubieras invertido?". Ticker aislado,
  // SIN portfolioId: a diferencia de simulate/simulateHistory, no hay
  // "antes/después" de una composición real. POST, no GET, mismo motivo
  // que las otras dos: el monto no debe quedar en una URL. Devuelve los
  // 4 periodos (YTD/1y/3y/5y) en una sola respuesta.
  buyAndHoldSimulation: (ticker: string, amount: number) =>
    postWithRetry(`/api/portfolio-exposure/buy-and-hold-simulation`, { ticker, amount }, { timeout: 30000 }),
  // Fase 10 — "¿Qué habría pasado si hubieras invertido?" con la posición
  // REAL del usuario: a diferencia de buyAndHoldSimulation (monto y
  // periodo elegidos en pantalla), aquí no se envía monto ni periodo —
  // el backend lee las compras reales ya guardadas en Portafolio para
  // este ticker (ver app/services/portfolio_exposure/historical.py
  // simulate_real_position_buy_and_hold).
  buyAndHoldRealPosition: (portfolioId: string, ticker: string) =>
    postWithRetry(`/api/portfolio-exposure/${portfolioId}/buy-and-hold-simulation/real-position`, { ticker }, { timeout: 30000 }),
  // Nuvos Plus — Portfolio Simulator ("Strategy Builder", 2026-12-30):
  // asignación hipotética entre ETFs/acciones, sin portfolioId (no gira
  // sobre una posición real). `allocations` en puntos porcentuales
  // (0-100), igual que el resto de la UI — el backend los divide por 100.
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
  // Portfolio X-Ray — correlación + correlación en caídas REALES
  // (2026-12-31), reemplazando el prototipo de demostración de Fase 4.
  getCorrelation: (portfolioId: string = "default") =>
    getWithRetry(`/api/portfolio-exposure/correlation/${portfolioId}`, { timeout: 25000 }),
  // Portfolio Builder Fase 3 (2027-01-01) — el mismo diagnóstico de
  // correlación/riesgo, pero para un portafolio HIPOTÉTICO (armado en
  // Strategy Lab, guardado o no) en vez del real. POST porque las
  // asignaciones van en el body, no en la URL. No usa getWithRetry: no hay
  // portfolio_id que reintentar, el body cambia con cada portafolio elegido.
  getHypotheticalCorrelation: (allocations: Record<string, number>, name?: string) =>
    api.post("/api/portfolio-exposure/correlation/hypothetical", { allocations, name }, { timeout: 25000 }),
};

// Nuvos Plus — saved hypothetical portfolios (Fase 2, 2027-01-01). Plain
// api.* calls, no retry wrapper — same convention as `watchlist` above:
// create/update/delete are not safe to blindly retry (a retried POST would
// create a duplicate saved portfolio), so only reads would ever be
// retry-safe, and this list is always small (capped at 10 server-side).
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

export const voiceCallsApi = {
  list: () => api.get("/api/voice/calls"),
  get: (id: string) => api.get(`/api/voice/calls/${id}`),
  delete: (id: string) => api.delete(`/api/voice/calls/${id}`),
  getTicket: () => api.post("/api/voice/call/ticket"),
};

// Every adminApi call gets an explicit timeout — this panel hits a
// possibly stale Railway process (see the Oct 21-22 incident) and, for
// resync, Stripe itself on top of that, so a hung request used to spin
// buttons/spinners forever with no error ever shown.
export const adminApi = {
  getUserSnapshot: (email: string) => api.get("/api/admin/user-snapshot", { params: { email }, timeout: 30000 }),
  setPremium: (email: string, enabled: boolean, duration: string = "none") =>
    api.post("/api/admin/set-premium", { email, enabled, duration }, { timeout: 30000 }),
  usersList: () => api.get("/api/admin/users-list", { timeout: 30000 }),
  resyncSubscription: (email: string) =>
    api.post("/api/admin/resync-subscription", { email }, { timeout: 30000 }),
  subscriptionAuditLog: (email?: string, limit: number = 200) =>
    api.get("/api/admin/subscription-audit-log", { params: { email, limit }, timeout: 30000 }),
  systemHealth: () => api.get("/api/admin/system-health"),
  testMarketOpen: () => api.post("/api/admin/test-market-open"),
  testPriceAlertWhy: (ticker: string, pct: number) =>
    api.post("/api/admin/test-price-alert-why", null, { params: { ticker, pct } }),
  clearPriceWhyCache: (tickers: string) =>
    api.post("/api/admin/clear-price-why-cache", null, { params: { tickers } }),
  llmUsage: (days: number = 1) =>
    api.get("/api/admin/llm-usage", { params: { days } }),
  refreshUndervaluedScreener: () => api.post("/api/admin/refresh-undervalued-screener"),
  pollUndervaluedScreenerBatch: () => api.post("/api/admin/poll-undervalued-screener-batch"),
  undervaluedScreenerStatus: () => api.get("/api/admin/undervalued-screener-status"),
  businessOverview: (forceRefresh: boolean = false) =>
    api.get("/api/admin/business-overview", { params: { force_refresh: forceRefresh } }),
  activityToday: () => api.get("/api/admin/activity-today"),
  businessOverviewHistory: (days: number = 56) =>
    api.get("/api/admin/business-overview/history", { params: { days } }),
  operatingCosts: () => api.get("/api/admin/operating-costs"),
  upsertOperatingCost: (name: string, monthlyUsd: number, notes?: string) =>
    api.put("/api/admin/operating-costs", { name, monthly_usd: monthlyUsd, notes }),
  deleteOperatingCost: (id: string) => api.delete(`/api/admin/operating-costs/${id}`),
};

export default api;
