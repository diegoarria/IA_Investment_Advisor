import logging
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded
from app.core.config import settings
from app.core.limiter import limiter
from app.api.routes import auth, profile, chat, market, notifications, screener, billing, learn, sync, paper, referral, support, earnings, simulate, decisions, watchlist, financials, brokerage, belvo, notification_settings, price_alerts, actions, upsells, wrapped, monthly_report, push, feedback, profile_financial, library, voice_call, benchmark, admin, research_engine, investment_graph, explain, cash_holdings, dividends, checklist, weekly_rituals, morning_brief, smart_alerts, logo, telemetry, imports, etf, etf_total_ownership, portfolio_exposure, portfolio_lab, saved_portfolios, qualitative_content, radar_thesis, radar_catalog, annual_returns, radar_export, vault_links, vault
from app.core.limiter import rate_limit_exceeded_handler

_is_dev = settings.environment == "development"

app = FastAPI(
    title="Nuvo API",
    description="Educational AI investment advisor — teaches you to think like a professional investor",
    version="1.0.0",
    docs_url="/docs" if _is_dev else None,
    redoc_url="/redoc" if _is_dev else None,
    openapi_url="/openapi.json" if _is_dev else None,
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)


@app.on_event("startup")
async def _widen_thread_pool():
    """Every Supabase query in this app runs via `asyncio.to_thread(...)`
    (see app/core/database.py's run_query) — the supabase-py client used
    throughout is synchronous, so this is how it's called from async route
    handlers without blocking the event loop. `asyncio.to_thread` submits
    to Python's DEFAULT executor, which defaults to only
    `min(32, os.cpu_count() + 4)` worker threads — on a small Railway
    instance (1-2 vCPUs) that's as few as 5-6 threads shared by EVERY
    concurrent request this whole gunicorn worker process is handling.
    Confirmed live 2026-09-16: 2 genuinely concurrent requests for the
    SAME user's subscription status intermittently failed to find a row
    that unquestionably existed (verified independently), while the exact
    same concurrent queries against fresh, unrelated Supabase clients
    outside this app's thread pool succeeded every time — isolating the
    contention to this process's thread pool, not Supabase/Postgres
    itself. Widening it doesn't eliminate every possible contention
    scenario (the real fix is migrating to supabase-py's native async
    client, `create_async_client`, which needs no thread-pool hop at all —
    a larger change deliberately not attempted here), but it directly
    relieves the bottleneck actually observed, immediately, at effectively
    zero cost (idle threads block on I/O, not CPU)."""
    import asyncio
    from concurrent.futures import ThreadPoolExecutor
    asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(max_workers=64))

_dev_origins = [
    "http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:8081",
    "http://localhost:19006", "http://127.0.0.1:8081", "http://localhost:3010", "http://127.0.0.1:3010",
]
_prod_origins = [
    "https://nuvosai.com",
    "https://www.nuvosai.com",
    "https://nuvosai.vercel.app",
    "https://ia-investment-advisor-adv5o8d43-diego-arria-s-projects.vercel.app",
]
# Never fall back to wildcard — always use the explicit allowlist
_origins = list({settings.frontend_url} | set(_prod_origins) | (set(_dev_origins) if _is_dev else set()))
if "*" in _origins:
    _origins = _prod_origins + (_dev_origins if _is_dev else [])
_all_origins = False

app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=not _all_origins,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    # X-Radar-Download-Token (2026-12-16): Nuvos Radar Reports' download-
    # token header — Web's browser CORS preflight needs it explicitly
    # allow-listed or the real GET gets blocked before it's even sent.
    allow_headers=["Authorization", "Content-Type", "X-Radar-Download-Token"],
)


logger = logging.getLogger("uvicorn.error")
# httpx logs every request URL at INFO — including ?token=<API key> — so keep it quiet.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


# Security headers on every response — an audit found none of these were set
# anywhere (backend or a platform config file), leaving no clickjacking
# protection, no MIME-sniffing protection, no HSTS enforcement declared by
# the app itself, and no CSP as a backstop if an XSS bug is ever found.
@app.middleware("http")
async def _security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=()"
    if not _is_dev:
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains; preload"
    return response


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
    )

app.include_router(auth.router, prefix="/api")
app.include_router(profile.router, prefix="/api")
app.include_router(chat.router, prefix="/api")
app.include_router(market.router, prefix="/api")
app.include_router(notifications.router, prefix="/api")
app.include_router(screener.router,     prefix="/api")
app.include_router(billing.router,      prefix="/api")
app.include_router(learn.router,        prefix="/api")
app.include_router(sync.router,         prefix="/api")
app.include_router(paper.router,        prefix="/api")
app.include_router(referral.router,     prefix="/api")
app.include_router(support.router,      prefix="/api")
app.include_router(earnings.router,     prefix="/api")
app.include_router(simulate.router,     prefix="/api")
app.include_router(decisions.router,    prefix="/api")
app.include_router(investment_graph.router, prefix="/api")
app.include_router(cash_holdings.router,    prefix="/api")
app.include_router(dividends.router,        prefix="/api")
app.include_router(explain.router,      prefix="/api")
app.include_router(watchlist.router,    prefix="/api")
app.include_router(financials.router,   prefix="/api")
app.include_router(brokerage.router,             prefix="/api")
app.include_router(belvo.router,                 prefix="/api")
app.include_router(notification_settings.router, prefix="/api")
app.include_router(price_alerts.router,         prefix="/api")
app.include_router(actions.router,              prefix="/api")
app.include_router(upsells.router,              prefix="/api")
app.include_router(wrapped.router)
app.include_router(monthly_report.router)
app.include_router(logo.router, prefix="/api")
app.include_router(push.router,     prefix="/api")
app.include_router(feedback.router, prefix="/api")
app.include_router(profile_financial.router, prefix="/api")
app.include_router(library.router,           prefix="/api")
app.include_router(vault_links.router,       prefix="/api")
app.include_router(vault.router,             prefix="/api")
app.include_router(voice_call.router,        prefix="/api")
app.include_router(benchmark.router,         prefix="/api")
app.include_router(admin.router,             prefix="/api")
app.include_router(research_engine.router,   prefix="/api")
app.include_router(etf.router,               prefix="/api")
app.include_router(portfolio_exposure.router, prefix="/api")
app.include_router(portfolio_lab.router,      prefix="/api")
app.include_router(saved_portfolios.router,   prefix="/api")
app.include_router(etf_total_ownership.router, prefix="/api")
app.include_router(qualitative_content.router, prefix="/api")
app.include_router(radar_thesis.router, prefix="/api")
app.include_router(radar_catalog.router, prefix="/api")
app.include_router(radar_export.router, prefix="/api")
app.include_router(annual_returns.router, prefix="/api")
app.include_router(checklist.router,         prefix="/api")
app.include_router(weekly_rituals.router,    prefix="/api")
app.include_router(morning_brief.router,     prefix="/api")
app.include_router(smart_alerts.router,      prefix="/api")
app.include_router(telemetry.router,         prefix="/api")
app.include_router(imports.router,           prefix="/api")

# Scheduler runs in worker.py (separate process) — not here.
# This prevents duplicate job execution when the web process scales horizontally.


@app.get("/")
async def root():
    import os
    return {
        "name": "Nuvo",
        "version": "1.0.0",
        # Railway sets these automatically on every deploy — lets us confirm
        # exactly which commit is actually live, instead of guessing whether
        # a push actually deployed.
        "git_commit": os.getenv("RAILWAY_GIT_COMMIT_SHA", "unknown")[:12],
        "deployed_at": os.getenv("RAILWAY_DEPLOYMENT_ID", "unknown"),
        "status": "running",
        "docs": "/docs"
    }


@app.get("/health")
async def health():
    """Liveness only — always 200 if the process is up. Use /health/ready for
    a real dependency check (what orchestration/monitoring should actually
    poll before routing traffic to this instance)."""
    return {"status": "healthy"}


@app.get("/health/ready")
async def health_ready():
    """Readiness check: verifies the dependencies real requests actually need
    are reachable, not just that the Python process is alive. A previous
    audit flagged /health as liveness-only — meaning orchestration could keep
    routing traffic to an instance that's up but can't actually serve
    anything (e.g. Supabase unreachable). This is what should be polled
    instead for routing/alerting decisions.
    """
    import asyncio
    from app.core.database import get_supabase
    from app.core.config import settings

    checks: dict[str, dict] = {}
    overall_ok = True

    # Supabase — a trivial, cheap query (RLS-exempt via service_role, limited
    # to 1 row) just to confirm the connection + credentials are alive.
    try:
        db = get_supabase()
        await asyncio.wait_for(
            asyncio.to_thread(lambda: db.table("user_profiles").select("user_id").limit(1).execute()),
            timeout=5,
        )
        checks["supabase"] = {"ok": True}
    except Exception as e:
        # This endpoint is public/unauthenticated (polled by uptime
        # monitoring) — log the real error server-side but don't hand raw
        # exception text (potentially internal hostnames/connection detail)
        # back in the response body to anyone who asks.
        logger.warning("health/ready: supabase check failed: %s", e)
        checks["supabase"] = {"ok": False}
        overall_ok = False

    # Redis — only meaningful if configured; if REDIS_URL is unset we report
    # that explicitly rather than silently passing, since running without it
    # in production means caching/rate-limiting are per-process only (see
    # app/core/cache.py, app/core/limiter.py).
    if settings.redis_url:
        try:
            from app.core.cache import cache_set, cache_get
            probe_key = "health:redis:probe"
            await asyncio.to_thread(cache_set, probe_key, True, 10)
            ok = await asyncio.to_thread(cache_get, probe_key)
            checks["redis"] = {"ok": bool(ok), "configured": True}
            if not ok:
                overall_ok = False
        except Exception as e:
            logger.warning("health/ready: redis check failed: %s", e)
            checks["redis"] = {"ok": False, "configured": True}
            overall_ok = False
    else:
        checks["redis"] = {"ok": False, "configured": False, "note": "REDIS_URL not set — caching/rate-limiting are per-process only"}

    # Anthropic — presence-only check (a real API call here would cost money
    # on every health poll); a missing key is fail-fast at boot anyway since
    # it has no default in config.py, but confirmed here for completeness.
    checks["anthropic_key_present"] = {"ok": bool(settings.anthropic_api_key)}

    status_code = 200 if overall_ok else 503
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=status_code, content={"status": "healthy" if overall_ok else "degraded", "checks": checks})


# Deployed behind Railway's edge (gunicorn + UvicornWorker, launched with no
# --proxy-headers flag — that's a uvicorn CLI-only option, not reachable
# through gunicorn/UvicornWorker's own config), so without this,
# request.client.host is the load balancer's address, not the real client —
# every IP-based rate limit and client_ip() call would silently bucket all
# traffic behind one shared key. Wrapping at the ASGI level here works
# regardless of how the process is launched. trusted_hosts="*" is safe here
# specifically because Railway's edge is the only thing that can reach this
# process directly (not a public multi-hop proxy chain a client could inject
# a header into) — it terminates TLS and forwards internally.
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware
app = ProxyHeadersMiddleware(app, trusted_hosts="*")
