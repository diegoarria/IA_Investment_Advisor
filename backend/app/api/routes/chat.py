import asyncio
import base64
import logging
import os
import concurrent.futures

_ENRICH_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="chat-enrich")
import re
import json

logger = logging.getLogger("uvicorn.error")
from datetime import datetime, timedelta, timezone
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, File, Query
from fastapi.responses import StreamingResponse
from app.api.deps import get_current_user_id
from app.core.database import get_supabase, run_query
from app.models.user import ChatRequest, UserProfile, coerce_profile_row
from app.services import ai_service, investor_progress_service
from app.services.market_data_service import (
    get_market_context_for_message,
    get_global_market_context,
    detect_tickers,
)
from app.core.finnhub import fh_quote, fh_search
from app.core.limiter import limiter
from app.core.cache import cache_get, cache_set
from app.core.feature_flags import require_ai_enabled

from app.core.config import settings as _settings

# Centralized in app.core.config (Sep 2026 COGS work) — change them there or
# via env (FREE_MSG_LIMIT / PREMIUM_MSG_LIMIT / MSG_WINDOW_HOURS), not here.
FREE_MSG_LIMIT    = _settings.free_msg_limit
PREMIUM_MSG_LIMIT = _settings.premium_msg_limit
MSG_WINDOW_HOURS  = _settings.msg_window_hours

# Hard $ cap per day, FREE USERS ONLY — independent of the message-count
# limiter above (a free user well under 15 messages can still blow past a
# cost budget if their messages trigger long tool-calling loops). Premium
# users are gated by PREMIUM_MSG_LIMIT alone, not by $ spent — they're paying
# customers and the message-count cap is the intended lever for them.
# Enforced from llm_usage_log (added for cost-optimization rec #18), the only
# source of truth for actual $ spent, not just message count.
DAILY_COST_CAP_USD = _settings.free_daily_cost_cap_usd


# Diego, 2026-09-29: "SIEMPRE tiene que contestar" — Arthur is the first
# screen ad traffic lands on. Every model call in /message and
# /message/public goes through this: the primary model, then one retry on
# Haiku, then the GPT-mini generic answer, and only if ALL of them fail a
# 503 (which the web/mobile clients auto-retry). An exception or an empty
# reply from one provider never reaches the user as a dead end.
_FALLBACK_MODEL = "claude-haiku-4-5-20251001"


async def _resilient_reply(collect, model: str, message: str, history) -> str:
    """`collect(model)` runs chat_stream with that model and returns the
    full text. Tries `model`, then Haiku, then generate_generic_answer."""
    # Second pass is Haiku — for a free user (already on Haiku) that's simply
    # a retry, which is what a transient 529/timeout needs anyway.
    for attempt, m in enumerate((model, _FALLBACK_MODEL)):
        try:
            full = await asyncio.wait_for(collect(m), timeout=75)
            if full and full.strip():
                return full
            logger.warning("_resilient_reply: empty reply from %s (attempt %d)", m, attempt + 1)
        except Exception as e:
            logger.error("_resilient_reply: %s failed (attempt %d): %s", m, attempt + 1, e)
    from app.services.system_health import log_system_event
    log_system_event("arthur_fallback", f"primary={model} + haiku retry both failed, falling back to generic answer")
    try:
        generic = await asyncio.wait_for(
            ai_service.generate_generic_answer(message, conversation_history=history), timeout=45,
        )
        if generic and generic.strip():
            return generic
    except Exception as e:
        logger.error("_resilient_reply: generic fallback failed: %s", e)
    log_system_event("arthur_total_failure", f"primary={model}, haiku retry, and generic fallback all failed")
    raise HTTPException(status_code=503, detail="Arthur tuvo un problema temporal. Intenta de nuevo.")


async def _check_daily_cost_cap(user_id: str) -> None:
    from datetime import datetime, timezone
    db = get_supabase()
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()
    try:
        res = await run_query(
            db.table("llm_usage_log").select("cost_usd").eq("user_id", user_id).gte("created_at", today_start)
        )
        spent = sum(float(r.get("cost_usd") or 0) for r in (res.data or []))
    except Exception as e:
        # If llm_usage_log isn't queryable (e.g. migration not run yet), fail
        # OPEN — never block the mentor over a monitoring-table outage. This
        # cap is a safety net on top of the message-count limiter, not the
        # only line of defense.
        logger.warning("_check_daily_cost_cap: usage lookup failed, allowing through: %s", e)
        return
    if spent >= DAILY_COST_CAP_USD:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "cost_cap",
                "message": f"Alcanzaste el límite de gasto diario del mentor (${DAILY_COST_CAP_USD:.2f}). Vuelve mañana.",
            },
        )


def _is_premium(profile) -> bool:
    """True for premium/pro subscribers and users within their trial.
    Delegates to app.core.subscription.is_premium_active — the single
    canonical trial-window check shared across the whole app.

    Nuvos CARE, 2026-09-15: `profile is None` used to mean "treat as free"
    — but _get_user_profile returns None both when there's genuinely no
    row AND when a row exists but failed to parse (a real DB/schema
    hiccup, see that function's docstring). Conflating those meant a
    transient read error could silently downgrade a real Premium/trial/
    comp/Duo user to free-tier chat behavior. Failing open here (assume
    premium when we can't tell) is the correct default — the cost of an
    actual free/not-yet-onboarded user occasionally getting premium
    treatment during a rare error is nothing next to ever showing a real
    Premium user the Free wall."""
    if profile is None:
        return True
    from app.core.subscription import is_premium_active
    return is_premium_active(
        getattr(profile, "subscription_tier", None),
        getattr(profile, "trial_started_at", None),
        getattr(profile, "streak_bonus_premium_until", None),
    )


_LIVE_DATA_RE = re.compile(r"\bmi (portafolio|cuenta|posici[oó]n|inversi[oó]n)\b|\b(hoy|ahora|today|now)\b", re.IGNORECASE)

# Same trigger family as ai_service.py's "FORMATO OBLIGATORIO" scorecard block
# (kept in sync manually — both describe the same user intent). Gates the
# real computed fundamental-analysis fetch (fundamental_analysis_service),
# which is Premium-only (see _enrich_message) since it costs real data-fetch
# + compute time on top of the regular chat enrichment.
#
# Deliberately broad: "analiza X" / "analízame X" alone (no "a fondo" or any
# other qualifier needed) must trigger this — a plain "Analiza Micron" was
# previously missed (required "analiza.*a fondo" literally), which meant no
# real FMP data was ever fetched for the single most common way users ask
# for a company analysis, and Claude would hedge with "no tengo datos
# actualizados" instead of just fetching them. That must never happen now
# that FMP covers the full US market.
_DEEP_ANALYSIS_RE = re.compile(
    r"anal[ií]z\w*|an[aá]lisis (de|fundamental)|es buena (compra|inversi[oó]n)|"
    r"vale la pena|me conviene|\b(compro|entro a)\b|veredicto sobre|"
    r"qu[eé] opinas de|c[oó]mo ves|recomiendas (comprar|invertir)|"
    r"\banalyz\w*|what do you think of|good buy|worth investing|deep dive|full analysis",
    re.IGNORECASE,
)

# "Suggest me some stocks" intent — no named ticker yet (Claude proposes the
# candidates), so this can't trigger a real-data fetch the way _DEEP_ANALYSIS_RE
# does; it only needs to make sure the request reaches Claude (with the
# Nuvos Investment Score framework in the prompt) instead of the no-tools
# GPT-mini path, which would otherwise just free-associate company names.
_STOCK_SUGGESTION_RE = re.compile(
    r"sugi[eé]re(me)?|recomi[eé]nda(me)?|dame ideas|qu[eé] (empresas|acciones) (me recomiendas|deber[ií]a)|"
    r"empresas? para invertir|acciones? para invertir|ideas de inversi[oó]n|ideas de acciones|"
    r"suggest (me )?(some )?stocks|recommend (me )?stocks|stock ideas",
    re.IGNORECASE,
)

# "Show me undervalued stocks" intent — UNLIKE _STOCK_SUGGESTION_RE above,
# this one DOES trigger a real-data fetch: it reads the precomputed,
# DCF-backed undervalued_screener_service cache (real margin-of-safety
# numbers, refreshed weekly — see worker.py's job_refresh_undervalued_
# screener) and injects it so Claude narrates around REAL candidates,
# never invents tickers. Premium-only, same gate as _DEEP_ANALYSIS_RE.
_UNDERVALUED_SCREENER_RE = re.compile(
    r"acciones? subvaluada|empresas? subvaluada|acciones? (est[aá]n )?baratas?|"
    r"acciones? infravalorada|empresas? infravalorada|margen de seguridad|"
    r"undervalued stocks?|cheap stocks?",
    re.IGNORECASE,
)

# Personal capital-allocation decisions ("tengo $100,000, ¿negocio o bolsa?",
# "¿pago mi tarjeta o invierto?") — found 2026-09-27: with no ticker in the
# message these went to GPT-mini (generic 10-line prompt, 500 tokens), so the
# capital-allocation toolbox + big-life-decision protocol + the user's profile
# never reached them. The one "$100,000 MXN" example that did reach Claude
# only did so because "MXN" was misread as a ticker. Deliberately narrower
# than prompt_modules' capital triggers: textbook questions ("qué es una
# afore", "cuánto rinden los CETES") stay on the cheap path; only a concrete
# amount of the user's own money, or explicit "what do I do" / "X or Y"
# decision wording, gets the Claude tier.
_CAPITAL_AMOUNT_RE = re.compile(
    r"\$\s?\d|\d\s?(mil|k)\b|\d+\s?(usd|d[oó]lares|pesos|mxn|eur)\b",
    re.IGNORECASE,
)
_CAPITAL_DECISION_RE = re.compile(
    r"qu[eé] hago|no s[eé] (qu[eé]|que) hacer|qu[eé] me conviene|me conviene m[aá]s|"
    r"deber[ií]a (invertir|pagar|ahorrar|poner|emprender|renunciar|meter|usar)|"
    r"\bo (mejor|lo invierto|invierto|pago|ahorro|lo ahorro|emprendo|pongo)\b|"
    r"(poner|abrir|empezar|iniciar|arrancar) (un|mi) negocio|idea de negocio|emprend\w*|renunci\w*|"
    r"what should i do|should i (invest|pay|save|quit|start)",
    re.IGNORECASE,
)
_CAPITAL_CONTEXT_RE = re.compile(
    r"tengo|ahorr\w*|herencia|invert\w*|inversi[oó]n|negocio|deuda|tarjeta|cr[eé]dito|hipoteca|"
    r"casa|depa\w*|enganche|retiro|afore|cetes|bolsa|i have|saved|inheritance|invest\w*|debt",
    re.IGNORECASE,
)


def _is_capital_decision(message: str) -> bool:
    if _CAPITAL_DECISION_RE.search(message):
        return True
    return bool(_CAPITAL_AMOUNT_RE.search(message) and _CAPITAL_CONTEXT_RE.search(message))


def _needs_claude_analysis(message: str, has_images: bool) -> bool:
    """True when a question needs real market data, a specific ticker/company,
    the user's own portfolio, tool calls, or images — anything GPT-5.4-mini
    can't answer without hallucinating (it gets no tools, no live enrichment).

    Everything else (general financial chat, education, metric explanations,
    "am I diversified" style questions) is considered "basic" and routed to
    the cheaper mini model first, for both free and premium users — this is
    the gate for that routing decision in chat_message() below.
    """
    if has_images:
        return True
    if detect_tickers(message):
        return True
    if _DEEP_ANALYSIS_RE.search(message):
        return True
    if _STOCK_SUGGESTION_RE.search(message):
        return True
    if _UNDERVALUED_SCREENER_RE.search(message):
        return True
    if _is_capital_decision(message):
        return True
    return bool(_LIVE_DATA_RE.search(message))


_COST_PROTECTION_REPLY_ES = (
    "Has usado a Arthur muchísimo este mes, y quiero seguir dándote respuestas de calidad. "
    "Para mantener el servicio sostenible, hagamos una pausa en las conversaciones largas: "
    "tu acceso completo se renueva el día 1 del próximo mes. Mientras tanto tu portafolio, "
    "watchlist, alertas y análisis siguen funcionando normal."
)
_COST_PROTECTION_DAILY_ES = (
    "Hoy ha sido un día muy intenso con Arthur y quiero seguir dándote respuestas de calidad. "
    "Hagamos una pausa: tu acceso a las conversaciones se renueva mañana. Mientras tanto tu "
    "portafolio, watchlist, alertas y análisis siguen funcionando normal."
)
_COST_PROTECTION_DAILY_EN = (
    "Today has been a very busy day with Arthur and I want to keep giving you quality answers. "
    "Let's pause: your access to conversations renews tomorrow. Meanwhile your portfolio, "
    "watchlist, alerts and analyses keep working as usual."
)
_COST_PROTECTION_REPLY_EN = (
    "You've used Arthur a lot this month, and I want to keep giving you quality answers. "
    "To keep the service sustainable, let's pause long conversations for now: your full access "
    "renews on the 1st of next month. Meanwhile your portfolio, watchlist, alerts and analyses "
    "keep working as usual."
)


async def _cost_guard_check(user_id: str, profile, premium: bool):
    """Premium economic protection + uso extra. Returns
    (blocked_reply | None, model_override | None).

    Diego, 2026-09-29: Arthur ALWAYS answers — this never returns a blocked
    reply anymore. Past the usage included in the plan (app.services.
    usage_overage) the user either has uso extra on (full model, billed in
    blocks up to their cap) or Arthur keeps answering on the cheaper model
    until the month resets. A day-level spike past the daily cap also just
    downgrades the model. Fails open on any error."""
    if not premium:
        return None, None
    try:
        from app.services import cost_guard, usage_overage
        decision = await cost_guard.evaluate(user_id)
        economy = await usage_overage.use_economy_model(user_id, profile)
    except Exception as exc:
        logger.warning("_cost_guard_check failed open for %s: %s", user_id, exc)
        return None, None
    if economy or decision.reason == "daily_cap":
        return None, _settings.cost_protection_model
    return None, None


async def _check_and_increment_msg_limit(user_id: str, profile: UserProfile) -> None:
    is_premium = _is_premium(profile)
    limit = PREMIUM_MSG_LIMIT if is_premium else FREE_MSG_LIMIT

    db = get_supabase()
    now = datetime.now(timezone.utc)

    # A plain read-then-write (select msg_count, compare, update +1) let two
    # concurrent requests both read the same count, both pass the limit
    # check, and both write the same N+1 — silently losing an increment and
    # letting a user exceed their daily limit indefinitely under concurrent
    # bursts (double-submit, flaky-network retry). increment_msg_count_if_allowed
    # does the window-reset/limit-check/increment as one atomic row-locked
    # statement in Postgres, so concurrent callers serialize instead of racing.
    rpc_res = await run_query(
        db.rpc("increment_msg_count_if_allowed", {
            "p_user_id": user_id,
            "p_limit": limit,
            "p_window_hours": MSG_WINDOW_HOURS,
        })
    )
    row = rpc_res.data[0] if rpc_res.data else None
    if not row or row.get("allowed"):
        return

    window_start = now
    try:
        window_start = datetime.fromisoformat(str(row["window_start"]).replace("Z", "+00:00"))
    except Exception:
        pass
    reset_at = window_start + timedelta(hours=MSG_WINDOW_HOURS)
    mins = max(1, int((reset_at - now).total_seconds() / 60))
    if is_premium:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "msg_limit",
                "message": "Has alcanzado tu límite diario con el mentor. Tu acceso se renueva mañana.",
                "reset_in_minutes": mins,
            },
        )
    else:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "msg_limit",
                "message": f"Alcanzaste el límite de {FREE_MSG_LIMIT} mensajes. Vuelve en {mins} min o activa Premium.",
                "reset_in_minutes": mins,
            },
        )

# Guest ("Explorar sin cuenta", no account at all) message allowance — a
# real cache-backed counter, mirroring screener.py's _check_and_increment_
# guest_vi_search_limit for the same reason: there's no user_profiles row to
# key a DB-side counter on. Deliberately lower than FREE_MSG_LIMIT (15/24h,
# for a logged-in free account) since a guest hasn't even created an
# account — this is a taste of real Arthur, not a substitute for signing up.
_GUEST_CHAT_MSG_LIMIT = 5
_GUEST_CHAT_WINDOW_HOURS = 24 * 7


def _guest_chat_msg_key(guest_id: str) -> str:
    return f"guest_chat_msg:{guest_id}"


async def _check_and_increment_guest_msg_limit(guest_id: str) -> None:
    now = datetime.now(timezone.utc)
    key = _guest_chat_msg_key(guest_id)
    entry = cache_get(key)
    window_start = None
    if entry:
        try:
            window_start = datetime.fromisoformat(entry["window_start"])
        except Exception:
            window_start = None

    if window_start is None or (now - window_start) >= timedelta(hours=_GUEST_CHAT_WINDOW_HOURS):
        cache_set(key, {"count": 1, "window_start": now.isoformat()}, ttl=_GUEST_CHAT_WINDOW_HOURS * 3600)
        return

    count = entry.get("count", 0) if entry else 0
    if count >= _GUEST_CHAT_MSG_LIMIT:
        reset_at = window_start + timedelta(hours=_GUEST_CHAT_WINDOW_HOURS)
        days_left = max(1, int((reset_at - now).total_seconds() / 86400))
        raise HTTPException(
            status_code=429,
            detail={
                "code": "guest_msg_limit",
                "message": f"Ya usaste tus {_GUEST_CHAT_MSG_LIMIT} mensajes gratis con Arthur esta semana. Crea una cuenta gratis para seguir chateando, o vuelve en {days_left} día(s).",
                "reset_in_days": days_left,
            },
        )

    cache_set(key, {"count": count + 1, "window_start": window_start.isoformat()}, ttl=_GUEST_CHAT_WINDOW_HOURS * 3600)


router = APIRouter(prefix="/chat", tags=["chat"])


async def _get_user_profile(user_id: str) -> UserProfile | None:
    try:
        db = get_supabase()
        result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
        if result.data:
            return UserProfile(**coerce_profile_row(result.data[0]))
    except Exception as exc:
        # A row that exists but fails to parse (the Aug 16 incident class —
        # see coerce_profile_row's own docstring) used to silently return
        # None here, indistinguishable from "no profile" — this feeds
        # _is_premium() below, so a real Premium user could get silently
        # downgraded to free-tier chat behavior with zero trace (2026-08-26
        # full-sweep audit; market.py's copy of this same helper was
        # already fixed, this independent one in chat.py was not).
        logger.error("_get_user_profile(%s): row exists but failed to parse: %s", user_id, exc)
    return None


def _extract_bscore(reply: str) -> tuple[str, dict | None]:
    """Strip the hidden BSCORE tag from Claude's reply and parse it."""
    match = re.search(r'<!--\s*BSCORE:\s*(\{.*?\})\s*-->', reply, re.DOTALL)
    if match:
        try:
            data = json.loads(match.group(1))
            clean = reply[:match.start()].rstrip()
            return clean, data
        except Exception:
            pass
    return reply, None


def _extract_action(reply: str) -> tuple[str, list | None]:
    """Strip the hidden ACTION tag and parse suggested actions."""
    match = re.search(r'<!--\s*ACTION:\s*(\{.*?\})\s*-->', reply, re.DOTALL)
    if match:
        try:
            data = json.loads(match.group(1))
            actions = data.get("actions", [])
            clean = reply[:match.start()].rstrip()
            return clean, actions if actions else None
        except Exception:
            pass
    return reply, None


async def _get_memory_context(user_id: str) -> str | None:
    """Fetch last 10 messages from chat_history to inject as memory."""
    try:
        db = get_supabase()
        result = await run_query(
            db.table("chat_history")
            .select("role, content, created_at")
            .eq("user_id", user_id)
            .order("created_at", desc=True)
            .limit(10)
        )
        msgs = list(reversed(result.data or []))
        if not msgs:
            return None
        lines = []
        for m in msgs:
            role = "Usuario" if m["role"] == "user" else "Nuvos"
            content = m["content"][:300] + ("..." if len(m["content"]) > 300 else "")
            lines.append(f"{role}: {content}")
        return "\n".join(lines)
    except Exception:
        return None


async def _weekly_question_answers(db, votes: list[dict]) -> list[dict]:
    """votes (daily_question_votes rows) -> [{date, question, choice_text, other_text}],
    Spanish text, most recent first. Never raises — worst case Arthur just
    doesn't see this block."""
    if not votes:
        return []
    try:
        ids = list({v["question_id"] for v in votes})
        q_res = await run_query(
            db.table("daily_questions")
            .select("id, question_es, option_a_es, option_b_es")
            .in_("id", ids)
        )
        by_id = {q["id"]: q for q in (q_res.data or [])}
        answers = []
        for v in votes:
            q = by_id.get(v["question_id"])
            if not q:
                continue
            picked_a = v["choice"] == "a"
            answers.append({
                "date": v.get("date", ""),
                "question": q["question_es"],
                "choice_text": q["option_a_es"] if picked_a else q["option_b_es"],
                "other_text": q["option_b_es"] if picked_a else q["option_a_es"],
            })
        return answers
    except Exception as exc:
        logger.warning("_weekly_question_answers failed: %s", exc)
        return []


async def _get_mentor_deep_context(user_id: str) -> tuple[str | None, str | None, list[dict], dict]:
    """Fetch portfolio, decisions, watchlist, extended profile, and recent
    weekly reflections in parallel for the mentor. Diego's request (Aug
    16): Arthur already had the buy/sell "Diario de Decisiones" — this
    adds the Saturday ritual's own reflections (weekly_reflections: qué
    salió bien / qué aprendiste / qué harías diferente), same real-data-
    injection pattern, no new AI cost.

    Returns (deep_context, live_market_context) — split apart (Sep 2026 cost
    fix) because deep_context goes into chat_stream's prompt-cache-eligible
    static block while live_market_context (prices, which change every
    ~60s) goes into the uncached dynamic addendum. Folding live prices into
    the static block used to invalidate the ~30K-token cache prefix on
    nearly every message — confirmed via llm_usage_log: chat_stream cost
    $0.03-0.09/msg on a cache write vs $0.004-0.015/msg on a cache read."""
    try:
        db = get_supabase()
        portfolio_res, decisions_res, watchlist_res, extended_res, reflections_res, pending_res, votes_res = await asyncio.gather(
            run_query(db.table("user_portfolio").select("positions").eq("user_id", user_id)),
            run_query(
                db.table("investment_decisions")
                .select("action, ticker, trigger, notes, thesis, created_at")
                .eq("user_id", user_id)
                .order("created_at", desc=True)
                .limit(20)
            ),
            run_query(db.table("watchlist").select("ticker, name").eq("user_id", user_id).order("added_at")),
            run_query(
                db.table("user_profiles")
                .select("behavioral_risk_score, maturity_score, streak_count, last_learn_date, investment_goal, investment_goal_amount, investment_horizon, knowledge_level")
                .eq("user_id", user_id)
            ),
            run_query(
                db.table("weekly_reflections")
                .select("week_start_date, went_well, learned, would_do_differently")
                .eq("user_id", user_id)
                .order("week_start_date", desc=True)
                .limit(4)
            ),
            # Decisiones/temas que el usuario dijo que quería revisar después
            # de algo ("lo pienso después del reporte") — guardadas vía el
            # tool save_pending_decision (ai_service.py) en la misma tabla
            # que ya alimenta el push de action_followup (worker.py).
            run_query(
                db.table("pending_actions")
                .select("id, action_label, due_at")
                .eq("user_id", user_id)
                .eq("status", "committed")
                .order("due_at")
                .limit(5)
            ),
            # Diego (2026-09-27): the weekly "Pregunta del Día" answers are
            # the user's own choices week over week — Arthur should know
            # them the same way he knows the Saturday reflections.
            run_query(
                db.table("daily_question_votes")
                .select("question_id, choice, date")
                .eq("user_id", user_id)
                .order("date", desc=True)
                .limit(8)
            ),
            return_exceptions=True,
        )

        # Parse positions — a user can have up to 3 portfolios (migration
        # 018_multi_portfolio.sql), so .eq("user_id", user_id) can return
        # multiple rows; flatten all of them instead of only the first,
        # or the Mentor reasons about a user's holdings from a partial view.
        positions: list[dict] = []
        if not isinstance(portfolio_res, Exception) and portfolio_res.data:
            for row in portfolio_res.data:
                raw = row.get("positions", [])
                if isinstance(raw, list):
                    positions.extend(raw)
                elif isinstance(raw, dict):
                    positions.extend(raw.get("positions", []))

        decisions: list[dict] = [] if isinstance(decisions_res, Exception) else (decisions_res.data or [])
        watchlist: list[dict] = [] if isinstance(watchlist_res, Exception) else (watchlist_res.data or [])
        reflections: list[dict] = [] if isinstance(reflections_res, Exception) else (reflections_res.data or [])
        extended: dict = {}
        if not isinstance(extended_res, Exception) and extended_res.data:
            extended = extended_res.data[0]
        pending_decisions: list[dict] = [] if isinstance(pending_res, Exception) else (pending_res.data or [])
        question_answers = await _weekly_question_answers(
            db, [] if isinstance(votes_res, Exception) else (votes_res.data or [])
        )

        # Fetch a live quote for every position + watchlist ticker in parallel so the
        # mentor always reasons over current market value/P&L, not just cost basis.
        # fh_quote() is cached 60s, so this is cheap even on every chat message.
        tickers = {
            (p.get("ticker") or "").upper() for p in positions if p.get("ticker")
        } | {
            (w.get("ticker") or "").upper() for w in watchlist if w.get("ticker")
        }
        quotes: dict[str, dict] = {}
        if tickers:
            results = await asyncio.gather(
                *(asyncio.to_thread(fh_quote, t) for t in tickers),
                return_exceptions=True,
            )
            for t, q in zip(tickers, results):
                if not isinstance(q, Exception) and q:
                    quotes[t] = q

        deep_ctx = ai_service.build_deep_user_context(
            extended, positions, decisions, watchlist, reflections, pending_decisions, question_answers
        )
        live_ctx = ai_service.build_live_market_snapshot(positions, watchlist, quotes)
        # Also returning the raw positions/quotes (not just the rendered
        # text blocks) so callers can pass them into chat_stream's Decision
        # Context / Portfolio Truth layer (decision_engine.py) — that layer
        # needs the real numbers to compute market-value-weighted
        # concentration itself, not a pre-rendered string.
        return deep_ctx, live_ctx, positions, quotes
    except Exception:
        return None, None, [], {}


# Fase 4C (Arthur Contextual Intelligence, Financial Intelligence Graph).
# Gated by the `contextual_retrieval` pilot flag (app.core.feature_flags) —
# OFF for every user not explicitly allowlisted. Wraps contextual_retrieval_
# service.gather_context (Fase 4B, built/tested in isolation) with the one
# rule this integration adds: a failure or timeout here must NEVER change
# how Arthur answers for anyone — it just means this turn gets no personal
# context, identical to today's behavior outside the pilot.
_CONTEXTUAL_RETRIEVAL_TIMEOUT = 3.0  # a handful of cheap structured reads in parallel; degrade, never hang the turn


async def _get_contextual_retrieval(
    user_id: str, message: str, positions: list[dict] | None, quotes: dict[str, dict] | None,
) -> tuple[str | None, dict | None]:
    from app.core.feature_flags import is_contextual_retrieval_enabled_for

    try:
        if not await is_contextual_retrieval_enabled_for(user_id):
            return None, None
    except Exception as e:
        logger.warning("_get_contextual_retrieval: flag check failed, treating as disabled: %s", e)
        return None, None

    try:
        from app.services.contextual_retrieval_service import gather_context
        result = await asyncio.wait_for(
            gather_context(user_id, message, positions=positions, quotes=quotes),
            timeout=_CONTEXTUAL_RETRIEVAL_TIMEOUT,
        )
        return result.prompt_block, result.to_diagnostics()
    except Exception as e:
        logger.warning("_get_contextual_retrieval: retrieval failed, continuing without it: %s", e)
        return None, None


_FUNDAMENTALS_TIMEOUT = 12.0  # generous — only reached for Premium + explicit deep-analysis intent
_MAX_FUNDAMENTALS_TICKERS = 2  # cap so a message naming several companies doesn't fan out N expensive fetches

# Words/phrases stripped out to isolate the likely company name when the
# curated COMPANY_TICKERS dict + bare-ticker regex in detect_tickers() find
# nothing — e.g. "Analiza Micron" has no hardcoded entry for Micron/MU, so
# this is what lets a live Finnhub symbol search resolve it instead of the
# request silently going through with zero real data.
_ANALYSIS_FILLER_RE = re.compile(
    r"anal[ií]z\w*|an[aá]lisis (de|fundamental)|es buena (compra|inversi[oó]n)|"
    r"vale la pena|me conviene|\b(compro|entro a)\b|veredicto sobre|dame tu|"
    r"qu[eé] opinas de|c[oó]mo ves|recomiendas (comprar|invertir)|"
    r"\banalyz\w*|what do you think of|good buy|worth investing|deep dive|full analysis|"
    r"a fondo|por favor|acci[oó]n|empresa|compañ[ií]a|company|stock",
    re.IGNORECASE,
)


def _resolve_ticker_via_search(message: str) -> list[str]:
    """Live fallback for company names outside the curated COMPANY_TICKERS
    dict (a ~70-name whitelist — Micron/MU, PG, etc. aren't in it). Strips
    the trigger phrasing out of the message and searches whatever's left via
    Finnhub's symbol search (cheap, cached 1h). Only called when the cheap
    dict/regex lookup in detect_tickers() already came up empty and the
    message clearly wants a company analysis — never on every message."""
    candidate = _ANALYSIS_FILLER_RE.sub(" ", message).strip(" ?¿!¡.,:;")
    candidate = re.sub(r"\s+", " ", candidate)
    if not candidate or len(candidate) > 60:
        return []
    try:
        results = fh_search(candidate)
    except Exception as e:
        logger.warning("_resolve_ticker_via_search(%r) failed: %s", candidate, e)
        return []
    # Finnhub's search ranks best-match first; only common-stock results are
    # useful here (skip warrants/options/OTC noise it sometimes returns).
    for r in results:
        if r.get("symbol") and r.get("type", "").lower() in ("common stock", "equity", ""):
            return [r["symbol"]]
    return []


def _fundamentals_context_block(tickers: list[str]) -> str:
    from app.services.fundamental_analysis_service import (
        get_fundamental_analysis,
        format_fundamental_analysis_for_prompt,
    )
    blocks = []
    for t in tickers[:_MAX_FUNDAMENTALS_TICKERS]:
        try:
            data = get_fundamental_analysis(t)
            if data and data.get("is_etf"):
                # Nuvos ETF Phase 0: tell Arthur plainly it's an ETF instead
                # of silently dropping the block or letting it guess — the
                # LLM sees this and should relay it, not fabricate a
                # stock-style analysis for a fund.
                blocks.append(f"[{t}] {data['message']}")
            elif data:
                blocks.append(format_fundamental_analysis_for_prompt(data))
        except Exception as e:
            logger.warning("_fundamentals_context_block(%s) failed: %s", t, e)
    return "\n\n".join(blocks)


def _undervalued_screener_context_block() -> str:
    """Real, DCF-backed undervalued candidates (see undervalued_screener_
    service — precomputed weekly, cache-only read here, never live
    computation inside a chat request). Empty string if the cache hasn't
    been populated yet (job hasn't run, or nothing currently qualifies)."""
    from app.services.undervalued_screener_service import get_undervalued, bootstrap_fill_if_empty_sync
    from datetime import datetime, timezone

    data = get_undervalued(limit=8)
    results = data.get("results") or []
    if not results:
        # Cache is completely empty — never surface "no data" to the user
        # if we can help it. This runs inside a worker thread (this function
        # is dispatched via _ENRICH_POOL.submit), so the blocking scan is
        # safe here; slower this one time, fast for every request after.
        bootstrap_fill_if_empty_sync()
        data = get_undervalued(limit=8)
        results = data.get("results") or []
    if not results:
        return (
            "[SCREENER DE ACCIONES SUBVALUADAS — SIN DATOS] El cache del screener semanal está vacío "
            "(el job de actualización no ha corrido todavía, o ninguna empresa del universo calificó esta "
            "semana) — dilo explícitamente, no inventes candidatos."
        )
    ts = data.get("generated_at") or 0
    generated_str = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d") if ts else "fecha desconocida"
    lines = [
        f"[SCREENER DE ACCIONES SUBVALUADAS — DATOS REALES, calculados con el mismo motor de DCF que el resto "
        f"de Nuvos, actualizado semanalmente. Snapshot de: {generated_str}. Estos son TODOS los candidatos reales "
        f"disponibles ahora mismo — nunca menciones un ticker que no esté en esta lista, nunca inventes uno adicional]:",
    ]
    for r in results:
        ts_scores = r.get("thesis_scores") or {}
        lines.append(
            f"  - {r['ticker']} ({r.get('company_name') or 'N/D'}, sector {r.get('sector') or 'N/D'}): "
            f"precio ${r.get('price')}, valor intrínseco base ${r.get('intrinsic_value_base')}, "
            f"margen de seguridad +{r.get('margin_of_safety_pct')}%, "
            f"Business Quality {ts_scores.get('business_quality', 'N/D')}/100, "
            f"Financial Strength {ts_scores.get('financial_strength', 'N/D')}/100"
        )
    return "\n".join(lines)


def _enrich_message(message: str, timeout: float = 3.0, premium: bool = False) -> str:
    """Prepend global market context + per-company context, and — Premium
    users asking for a full company verdict only — a real computed
    fundamental analysis (10-year trends, ROIC, deterministic DCF; see
    fundamental_analysis_service). Perplexity is deliberately not used here
    — it's reserved for notifications (price-alert WHY, major news) and Deep
    Research only."""
    f_global  = _ENRICH_POOL.submit(get_global_market_context)
    f_company = _ENRICH_POOL.submit(get_market_context_for_message, message)

    f_fundamentals = None
    if premium and _DEEP_ANALYSIS_RE.search(message):
        deep_tickers = detect_tickers(message)
        if not deep_tickers:
            # Company not in the curated COMPANY_TICKERS dict (e.g. "Analiza
            # Micron") — never skip the fetch just because it's not one of
            # the ~70 hardcoded names; resolve it live instead.
            deep_tickers = _resolve_ticker_via_search(message)
        if deep_tickers:
            f_fundamentals = _ENRICH_POOL.submit(_fundamentals_context_block, deep_tickers)

    f_screener = None
    if premium and _UNDERVALUED_SCREENER_RE.search(message):
        f_screener = _ENRICH_POOL.submit(_undervalued_screener_context_block)

    global_ctx  = ""
    company_ctx = ""
    fundamentals_ctx = ""
    screener_ctx = ""
    try:
        global_ctx = f_global.result(timeout=timeout)
    except Exception:
        pass
    try:
        company_ctx = f_company.result(timeout=timeout)
    except Exception:
        pass
    if f_fundamentals:
        try:
            fundamentals_ctx = f_fundamentals.result(timeout=_FUNDAMENTALS_TIMEOUT)
        except Exception:
            pass
    if f_screener:
        try:
            screener_ctx = f_screener.result(timeout=timeout)
        except Exception:
            pass

    parts = [message]
    if fundamentals_ctx:
        parts.append("\n\n" + fundamentals_ctx)
    if screener_ctx:
        parts.append("\n\n" + screener_ctx)
    if global_ctx:
        parts.append("\n\n" + global_ctx)
    if company_ctx:
        parts.append(company_ctx)
    return "\n".join(parts) if len(parts) > 1 else message


@router.post("/stream")
@limiter.limit("20/minute")
async def chat_stream(
    request: Request,
    body: ChatRequest,
    user_id: str = Depends(get_current_user_id),
    _ai_gate: None = Depends(require_ai_enabled),
):
    has_images = bool(body.images or body.image_data)

    # Cost fix, Sep 2026: this route was documented as having "no active
    # caller" (web and mobile both use /message below) and, on that
    # assumption, skipped /message's generic-question cache, GPT-mini
    # routing, AND daily cost cap — but it's still live, authenticated,
    # and rate-limited only 20/min. "No active caller today" is not a cost
    # control; a future mobile build regression (or anyone hitting this
    # URL directly) would have been a silent loophole around every spend
    # guard in the app. Added the same free-tier msg-limit + daily-cost-cap
    # checks /message enforces, so this route can't be cheaper to abuse.

    # Normalize: merge legacy single-image into the images list
    images = [{"data": img.data, "type": img.type} for img in body.images] if body.images else None
    if not images and body.image_data:
        images = [{"data": body.image_data, "type": body.image_type or "image/jpeg"}]

    # Fetch profile first (needed for premium check + enrichment timeout)
    profile = await _get_user_profile(user_id)
    if profile:
        await _check_and_increment_msg_limit(user_id, profile)
    premium = _is_premium(profile)
    if not premium:
        await _check_daily_cost_cap(user_id)
    blocked_reply, guard_model = await _cost_guard_check(user_id, profile, premium)
    if blocked_reply:
        async def _blocked():
            yield blocked_reply
        return StreamingResponse(_blocked(), media_type="text/plain")
    enrich_timeout = 4.0 if premium else 2.5

    async def _safe_enrich():
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(_enrich_message, body.message, enrich_timeout, premium),
                timeout=enrich_timeout + 1.0,
            )
        except Exception:
            return body.message

    async def _progress_ctx():
        # Premium-only, mirroring the dashboard's own gating — free users'
        # mentor doesn't get the deeper progress narrative either.
        if not premium:
            return None
        from app.api.routes.decisions import get_bias_context_for_mentor
        progress, bias = await asyncio.gather(
            investor_progress_service.build_progress_context_for_mentor(user_id),
            get_bias_context_for_mentor(user_id),
        )
        return "\n\n".join(p for p in (progress, bias) if p) or None

    async def _memory_ctx():
        # See the same-named helper in chat_message() below for why this is
        # skipped once the client already sent conversation_history.
        if body.conversation_history:
            return None
        return await _get_memory_context(user_id)

    if has_images:
        memory, (deep_ctx, live_ctx, positions, quotes), progress_ctx = await asyncio.gather(
            _memory_ctx(),
            _get_mentor_deep_context(user_id),
            _progress_ctx(),
        )
        enriched = body.message
    else:
        memory, (deep_ctx, live_ctx, positions, quotes), progress_ctx, enriched = await asyncio.gather(
            _memory_ctx(),
            _get_mentor_deep_context(user_id),
            _progress_ctx(),
            _safe_enrich(),
        )

    # Fase 4C — depends on `positions` from _get_mentor_deep_context above,
    # so it runs after that gather rather than inside it; the pilot flag
    # check below is the first thing it does, so this is a no-op for every
    # user outside the allowlist (one cheap cached flag read, nothing more).
    contextual_context, contextual_retrieval_meta = await _get_contextual_retrieval(
        user_id, body.message, positions, quotes,
    )

    async def generate():
        # This used to have no exception handling at all: if Claude erred
        # mid-stream (rate limit, 529 overloaded, network blip), the HTTP 200
        # + streaming headers were already sent, so the client just received
        # a silently truncated response with no error and no retry hint —
        # the core product's most exposed dependency degrading invisibly.
        # Yielding a clear terminal marker instead lets the frontend show
        # "the assistant had trouble responding, try again" rather than a
        # response that just stops mid-sentence with no explanation.
        try:
            async for chunk in ai_service.chat_stream(
                message=enriched,
                conversation_history=body.conversation_history,
                profile=profile,
                mentor=body.mentor,
                images=images,
                memory_context=memory,
                notification_context=body.notification_context,
                deep_context=deep_ctx,
                progress_context=progress_ctx,
                is_premium=premium,
                model=guard_model,
                live_market_context=live_ctx,
                raw_message=body.message,
                positions=positions,
                quotes=quotes,
                contextual_context=contextual_context,
                contextual_retrieval_meta=contextual_retrieval_meta,
            ):
                yield chunk
        except Exception as e:
            logger.error("chat_stream failed mid-response for user %s: %s", user_id, e)
            yield "\n\n[[NUVOS_STREAM_ERROR]] Tuvimos un problema generando la respuesta. Intenta de nuevo."

    return StreamingResponse(generate(), media_type="text/plain")


@router.post("/message")
@limiter.limit("30/minute")
async def chat_message(
    request: Request,
    body: ChatRequest,
    user_id: str = Depends(get_current_user_id),
    _ai_gate: None = Depends(require_ai_enabled),
):
    profile = await _get_user_profile(user_id)
    if profile:
        await _check_and_increment_msg_limit(user_id, profile)
    premium = _is_premium(profile)
    if not premium:
        await _check_daily_cost_cap(user_id)
    blocked_reply, guard_model = await _cost_guard_check(user_id, profile, premium)
    if blocked_reply:
        return {"reply": blocked_reply, "risk_assessment": None, "tickers": [], "actions": None}
    has_images = bool(body.images or body.image_data)

    # Diego, 2026-09-19 (root cause of every "still recommends" report that
    # day): this route's dual-routing gate below sends most non-ticker
    # questions ("dame una recomendación de en qué invertir" has no ticker)
    # to generate_generic_answer (GPT-mini, its own minimal system prompt
    # with ZERO recommendation guardrails) — completely bypassing
    # chat_stream/ai_service.py's REGLA CENTRAL, NIVEL 0/1, and every
    # blind-recommendation protection built today. Those only ever applied
    # to chat_stream itself, which this route often never reaches. Running
    # the same free, deterministic, no-LLM-call check used there FIRST
    # here — before caching, before the routing gate — closes that gap
    # regardless of which model would have handled the message.
    blind_reco_reply = ai_service._blind_recommendation_reply(body.message, body.conversation_history)
    if blind_reco_reply is not None:
        return {"reply": blind_reco_reply, "risk_assessment": None, "tickers": [], "actions": None}

    # Cost-optimization #8/#9: an exact repeat of a standalone textbook-style
    # question ("qué es un ETF") can be served from cache regardless of
    # provider — this is the narrow, conservative classifier (see
    # generic_qa_cache.py), kept separate from the broader GPT-mini routing
    # gate below because caching needs to be safe to share across ALL users
    # verbatim, which is a stricter bar than "doesn't need live data".
    from app.services.generic_qa_cache import classify_and_cache_key, get_cached_answer, store_answer
    cache_key = classify_and_cache_key(body.message, has_images, len(body.conversation_history))
    if cache_key:
        cached = get_cached_answer(cache_key)
        if cached:
            return {"reply": cached, "risk_assessment": None, "tickers": [], "actions": None}

    # Dual routing (default model for BOTH free and premium): anything that
    # doesn't need a specific ticker/company, the user's own portfolio, live
    # market data, or images goes to GPT-5.4-mini first — general financial
    # chat, education, metric explanations, "am I diversified" questions, etc.
    # Falls back to the Claude tier below untouched if OpenAI isn't
    # configured, the call fails, or the question needs real analysis
    # ("analízame esta acción" → _needs_claude_analysis is True).
    #
    # Diego, 2026-09-19 (root cause of every "Registrado pero no aparece en
    # el portafolio" report): a bare "sí"/"confirmo" reply to Arthur's own
    # purchase proposal has no ticker and matches none of the trigger
    # regexes above, so it was routed here to generate_generic_answer
    # (GPT-mini) — which gets NO tools param at all and can never call
    # confirm_pending_financial_action, the ONLY thing that writes to the
    # real portfolio. It just pattern-completed a plausible "Registrado"
    # reply from the conversation history instead. Verified directly in
    # Supabase: the pending_financial_actions row stayed status='pending'
    # forever because the confirmation never reached a model that could
    # act on it. If this user has a real money-moving proposal waiting,
    # the message MUST reach the tool-calling Claude tier no matter what
    # it says — checked with one cheap indexed lookup, only when the text
    # gate would otherwise have sent it to the toolless path.
    needs_claude = _needs_claude_analysis(body.message, has_images)
    if not needs_claude:
        pending_check = await run_query(
            get_supabase().table("pending_financial_actions").select("id")
            .eq("user_id", user_id).eq("status", "pending").limit(1)
        )
        if pending_check.data:
            needs_claude = True

    if not needs_claude:
        try:
            generic_answer = await ai_service.generate_generic_answer(
                body.message, conversation_history=body.conversation_history,
            )
        except Exception as e:
            logger.error("chat_message: generic answer failed, falling back to Claude: %s", e)
            generic_answer = None
        if generic_answer:
            if cache_key:
                store_answer(cache_key, generic_answer)
            return {"reply": generic_answer, "risk_assessment": None, "tickers": [], "actions": None}

    # Claude tier — reached when the question needs real analysis, or as a
    # safety-net fallback when GPT-mini was skipped/unavailable/failed above.
    # Free users always get Haiku. Premium users get Haiku only for the
    # narrow cacheable-generic case; anything else (including "basic"
    # questions that just happened to fail the mini call) gets Sonnet.
    is_generic_question = cache_key is not None
    chat_model = "claude-haiku-4-5-20251001" if (not premium or is_generic_question) else guard_model

    enrich_timeout = 4.0 if premium else 2.5
    try:
        tickers = await asyncio.to_thread(detect_tickers, body.message)
    except Exception as e:
        logger.error("chat_message: detect_tickers failed: %s", e)
        tickers = []
    try:
        enriched = await asyncio.to_thread(_enrich_message, body.message, enrich_timeout, premium) if not has_images else body.message
    except Exception as e:
        logger.error("chat_message: enrichment failed, sending raw message: %s", e)
        enriched = body.message
    images = [{"data": img.data, "type": img.type} for img in body.images] if body.images else None
    if not images and body.image_data:
        images = [{"data": body.image_data, "type": body.image_type or "image/jpeg"}]
    async def _progress_ctx():
        if not premium:
            return None
        from app.api.routes.decisions import get_bias_context_for_mentor
        progress, bias = await asyncio.gather(
            investor_progress_service.build_progress_context_for_mentor(user_id),
            get_bias_context_for_mentor(user_id),
        )
        return "\n\n".join(p for p in (progress, bias) if p) or None

    async def _memory_ctx():
        # The frontend already sends the last ~18-20 turns of the CURRENT
        # session as conversation_history (native multi-turn messages) — when
        # that's non-empty, chat_history's last-10 flattened into a text block
        # here would just repeat the same turns a second time in the prompt.
        # Only worth the DB read + extra tokens for a brand-new session (no
        # client-side history yet), where it gives cross-session continuity.
        if body.conversation_history:
            return None
        return await _get_memory_context(user_id)

    # Context is a nice-to-have — a failure building any piece of it must
    # never stop Arthur from answering.
    ctx_results = await asyncio.gather(
        _memory_ctx(),
        _get_mentor_deep_context(user_id),
        _progress_ctx(),
        return_exceptions=True,
    )
    memory = None if isinstance(ctx_results[0], BaseException) else ctx_results[0]
    if isinstance(ctx_results[1], BaseException):
        logger.error("chat_message: deep context failed: %s", ctx_results[1])
        deep_ctx = live_ctx = positions = quotes = None
    else:
        deep_ctx, live_ctx, positions, quotes = ctx_results[1]
    progress_ctx = None if isinstance(ctx_results[2], BaseException) else ctx_results[2]

    # Fase 4C — only reached on the Claude-tier path (this route's two
    # early-exit branches above, generic-QA cache and GPT-mini routing,
    # never touch deep_ctx/positions either, so retrieval would be wasted
    # work there — same reasoning as why those two skip _get_mentor_deep_
    # context already).
    contextual_context, contextual_retrieval_meta = await _get_contextual_retrieval(
        user_id, body.message, positions, quotes,
    )

    async def _collect(model_name: str) -> str:
        out = ""
        async for chunk in ai_service.chat_stream(
            message=enriched,
            conversation_history=body.conversation_history,
            profile=profile,
            mentor=body.mentor,
            images=images,
            memory_context=memory,
            notification_context=body.notification_context,
            deep_context=deep_ctx,
            progress_context=progress_ctx,
            is_premium=premium,
            model=model_name,
            live_market_context=live_ctx,
            raw_message=body.message,
            positions=positions,
            quotes=quotes,
            contextual_context=contextual_context,
            contextual_retrieval_meta=contextual_retrieval_meta,
        ):
            out += chunk
        return out

    full = await _resilient_reply(_collect, chat_model, body.message, body.conversation_history)
    clean_reply, bscore = _extract_bscore(full)
    clean_reply, actions = _extract_action(clean_reply)
    if cache_key:
        store_answer(cache_key, clean_reply)

    # Persist the reply server-side right away — fire-and-forget, same
    # pattern as the Investment Graph logging below. Arthur must ALWAYS
    # answer AND that answer must survive even if the client never comes
    # back to ask for it (tab closed, app killed mid-request): by the time
    # we're here the LLM call already happened and was already paid for,
    # so losing the reply with no trace is strictly worse than this extra
    # write. The client still does its own immediate optimistic save of the
    # USER's message before this request is even sent (unaffected by this),
    # but no longer needs to re-save the ASSISTANT's reply after the fact.
    if body.session_id:
        asyncio.create_task(_persist_chat_message(user_id, "assistant", clean_reply, body.session_id))

    # Uso extra: 70% / 90% / 100% usage alerts (once each per month).
    if premium:
        from app.services import usage_overage
        asyncio.create_task(usage_overage.maybe_notify(user_id, profile))

    if tickers:
        # Investment Graph — every question that mentions a ticker becomes a
        # timestamped node in that company's history. Fire-and-forget: a
        # logging failure must never affect the chat response itself.
        from app.services import investment_graph_service as graph_service
        for _ticker in tickers:
            asyncio.create_task(graph_service.log_event(
                user_id, _ticker, "question",
                payload={"question": body.message[:500], "reply_excerpt": clean_reply[:500]},
            ))

    return {"reply": clean_reply, "risk_assessment": bscore, "tickers": tickers, "actions": actions}


@router.post("/message/public")
@limiter.limit("10/minute")
async def chat_message_public(
    request: Request,
    body: ChatRequest,
    guest_id: str = Query(..., min_length=1),
    _ai_gate: None = Depends(require_ai_enabled),
):
    """No-auth counterpart of /message for guests ("Explorar sin cuenta")
    browsing without an account — Diego wanted Chat with Arthur (guest
    mode's own default landing screen, see enterGuestMode()'s callers) to
    actually work instead of every message silently 401ing.

    Deliberately minimal compared to the authenticated route: no profile
    (there isn't one), no memory/deep/progress context (nothing to draw on
    without an account), always the cheap dual-routing/Haiku tier a free
    user gets (never Sonnet), and no Investment Graph logging (nothing to
    attribute a question to). Gated by _check_and_increment_guest_msg_limit
    instead of the DB-backed per-account counter — same cache-based pattern
    as screener.py's guest search limit, for the same reason (no
    user_profiles row to key a counter on)."""
    guest_id = (guest_id or "").strip()
    await _check_and_increment_guest_msg_limit(guest_id)

    has_images = bool(body.images or body.image_data)

    # See the identical check in chat_message() above — same root-cause fix.
    blind_reco_reply = ai_service._blind_recommendation_reply(body.message, body.conversation_history)
    if blind_reco_reply is not None:
        return {"reply": blind_reco_reply, "risk_assessment": None, "tickers": [], "actions": None}

    from app.services.generic_qa_cache import classify_and_cache_key, get_cached_answer, store_answer
    cache_key = classify_and_cache_key(body.message, has_images, len(body.conversation_history))
    if cache_key:
        cached = get_cached_answer(cache_key)
        if cached:
            return {"reply": cached, "risk_assessment": None, "tickers": [], "actions": None}

    if not _needs_claude_analysis(body.message, has_images):
        try:
            generic_answer = await ai_service.generate_generic_answer(
                body.message, conversation_history=body.conversation_history,
            )
        except Exception as e:
            logger.error("chat_message_public: generic answer failed, falling back to Claude: %s", e)
            generic_answer = None
        if generic_answer:
            if cache_key:
                store_answer(cache_key, generic_answer)
            return {"reply": generic_answer, "risk_assessment": None, "tickers": [], "actions": None}

    # Free-tier tier: always Haiku, same as an authenticated free user.
    chat_model = "claude-haiku-4-5-20251001"

    try:
        tickers = await asyncio.to_thread(detect_tickers, body.message)
    except Exception as e:
        logger.error("chat_message_public: detect_tickers failed: %s", e)
        tickers = []
    try:
        enriched = await asyncio.to_thread(_enrich_message, body.message, 2.5, False) if not has_images else body.message
    except Exception as e:
        logger.error("chat_message_public: enrichment failed, sending raw message: %s", e)
        enriched = body.message
    images = [{"data": img.data, "type": img.type} for img in body.images] if body.images else None
    if not images and body.image_data:
        images = [{"data": body.image_data, "type": body.image_type or "image/jpeg"}]

    async def _collect(model_name: str) -> str:
        out = ""
        async for chunk in ai_service.chat_stream(
            message=enriched,
            conversation_history=body.conversation_history,
            profile=None,
            mentor=body.mentor,
            images=images,
            memory_context=None,
            notification_context=None,
            deep_context=None,
            progress_context=None,
            is_premium=False,
            model=model_name,
        ):
            out += chunk
        return out

    full = await _resilient_reply(_collect, chat_model, body.message, body.conversation_history)
    clean_reply, bscore = _extract_bscore(full)
    clean_reply, actions = _extract_action(clean_reply)
    if cache_key:
        store_answer(cache_key, clean_reply)

    return {"reply": clean_reply, "risk_assessment": bscore, "tickers": tickers, "actions": actions}


async def _persist_chat_message(user_id: str, role: str, content: str, session_id: Optional[str]) -> bool:
    """Shared by /save-message (client-driven) and chat_message's own
    fire-and-forget server-side save — see chat_message's call of this
    for why the assistant reply also gets persisted here directly instead
    of relying solely on the client calling /save-message afterwards."""
    try:
        from datetime import datetime
        db = get_supabase()
        # A message send and a delete of that same session can race (the
        # user sends, then deletes before the save-message POST resolves).
        # Without this check, a save that lands AFTER the delete silently
        # resurrects the "deleted" session with just this one message.
        if session_id:
            tombstoned = await run_query(
                db.table("chat_deleted_sessions").select("session_id")
                  .eq("user_id", user_id).eq("session_id", session_id)
            )
            if tombstoned.data:
                return False
        record = {
            "user_id": user_id,
            "role": role,
            "content": content,
            "created_at": datetime.utcnow().isoformat(),
            "session_id": session_id,
        }
        await run_query(db.table("chat_history").insert(record))
        return True
    except Exception as exc:
        logger.error("_persist_chat_message: insert failed for user %s: %s", user_id, exc)
        return False


@router.post("/save-message")
async def save_message(
    request: dict,
    user_id: str = Depends(get_current_user_id)
):
    saved = await _persist_chat_message(
        user_id, request.get("role"), request.get("content"), request.get("session_id"),
    )
    # Used to return {"saved": True} even when the insert failed — an
    # explicit lie to the client, and the message silently never persists
    # to chat history with zero trace (2026-08-26 full-sweep audit).
    return {"saved": saved} if saved else {"saved": False, "reason": "error"}


@router.post("/transcribe")
@limiter.limit("30/minute")
async def transcribe_audio(
    request: Request,
    audio: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Convert voice recording to text using OpenAI Whisper."""
    from app.services.voice_service import transcribe_audio_bytes
    audio_bytes = await audio.read()
    # Whisper's own API cap is 25MB — reject early instead of paying for the
    # upload + a guaranteed-to-fail provider call. There was no server-side
    # limit here before (only whatever the client happened to send), an
    # easy memory/cost-abuse lever otherwise. Outside the try/except below
    # so this 413 doesn't get caught and rewrapped as a 500.
    if len(audio_bytes) > 25 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="El audio es demasiado grande (máx. 25 MB)")
    try:
        text = await transcribe_audio_bytes(
            audio_bytes,
            filename=audio.filename or "audio.m4a",
            content_type=audio.content_type or "audio/m4a",
        )
        return {"text": text}
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al transcribir: {str(e)}")


@router.post("/speak")
@limiter.limit("30/minute")
async def speak_text(
    request: Request,
    body: dict,
    user_id: str = Depends(get_current_user_id),
):
    """Convert text to speech. Uses ElevenLabs if configured, else OpenAI TTS."""
    from app.services.voice_service import synthesize_speech_b64
    text = (body.get("text") or "").strip()[:2000]
    if not text:
        raise HTTPException(status_code=400, detail="text requerido")
    try:
        return {"audio": await synthesize_speech_b64(text)}
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al generar voz: {str(e)}")


@router.delete("/history/{session_id}")
async def delete_history_session(
    session_id: str,
    user_id: str = Depends(get_current_user_id)
):
    """Deletes every chat_history row for one conversation (session_id),
    scoped to the caller, AND records a tombstone so it can never resurrect —
    a hard delete alone wasn't enough: a queued /save-message call that
    races the delete, a cross-device sync poll, or a stale locally cached
    copy of the session on another browser/device could all silently
    re-insert or re-merge it back in. The tombstone is written first, before
    the delete, so a save-message that's mid-flight at this exact instant
    still sees it and refuses to re-insert."""
    db = get_supabase()
    # "legacy" (client-side synthetic id for pre-session_id messages, which
    # have session_id IS NULL) never had a real id to tombstone — nothing
    # can ever re-target that bucket by session_id, so skip the tombstone.
    if session_id != "legacy":
        await run_query(
            db.table("chat_deleted_sessions")
              .upsert({"user_id": user_id, "session_id": session_id}, on_conflict="user_id,session_id")
        )
    q = db.table("chat_history").delete().eq("user_id", user_id)
    q = q.is_("session_id", "null") if session_id == "legacy" else q.eq("session_id", session_id)
    await run_query(q)
    return {"deleted": True}


@router.get("/proactive/pending")
async def proactive_pending(user_id: str = Depends(get_current_user_id)):
    """The newest conversation Arthur started that this user hasn't opened
    yet — the chat opens straight into it (web + mobile)."""
    from app.services import arthur_proactive
    return {"thread": await arthur_proactive.pending_thread(user_id)}


@router.get("/proactive/actions")
async def proactive_actions(session_id: str, user_id: str = Depends(get_current_user_id)):
    from app.services import arthur_proactive
    return {"actions": await arthur_proactive.thread_actions(user_id, session_id)}


@router.post("/proactive/opened")
async def proactive_opened(body: dict, user_id: str = Depends(get_current_user_id)):
    from app.services import arthur_proactive
    await arthur_proactive.mark_opened(user_id, body.get("thread_id"), body.get("session_id"))
    return {"ok": True}


@router.get("/history")
async def get_history(
    limit: int = 500,
    since: str | None = None,
    user_id: str = Depends(get_current_user_id)
):
    try:
        db = get_supabase()
        q = (
            db.table("chat_history")
            .select("id, role, content, created_at, session_id")
            .eq("user_id", user_id)
        )
        if since:
            q = q.gt("created_at", since).order("created_at", desc=False)
        else:
            q = q.order("created_at", desc=True).limit(limit)
        result = await run_query(q)
        msgs = result.data if since else list(reversed(result.data))

        deleted_result = await run_query(
            db.table("chat_deleted_sessions").select("session_id").eq("user_id", user_id)
        )
        deleted_ids = {row["session_id"] for row in (deleted_result.data or [])}

        if deleted_ids:
            # Self-heal: a message that raced a delete (see /save-message)
            # can still have landed as a stray row before that fix existed,
            # or before this deploy. Purge it here too, not just filter it
            # out of this response, so it can't keep resurfacing forever.
            stray = [m for m in msgs if m.get("session_id") in deleted_ids]
            if stray:
                stray_ids = {m["id"] for m in stray}
                await run_query(
                    db.table("chat_history").delete().eq("user_id", user_id).in_("id", list(stray_ids))
                )
            msgs = [m for m in msgs if m.get("session_id") not in deleted_ids]

        return {"messages": msgs, "deleted_session_ids": list(deleted_ids)}
    except Exception:
        return {"messages": [], "deleted_session_ids": []}
