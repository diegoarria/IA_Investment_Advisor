import logging
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException
from app.api.deps import get_current_user_id
from app.api.routes.market import _get_user_profile
from app.core.database import get_supabase, run_query
from app.core.cache import cache_get, cache_set
from app.services import ai_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/decisions", tags=["decisions"])

_TTL_BIAS = 3600  # 1 hour


async def _fetch_decisions_or_raise(user_id: str, limit: int = 100, before: str | None = None) -> list[dict]:
    """Core query — RAISES on failure, unlike _get_decisions below. Fase
    C.1: Vault Overview needs to tell "no decisions yet" (empty list)
    apart from "couldn't query decisions right now" (a real error), and
    _get_decisions's own swallow-and-log contract (next docstring) makes
    those two cases indistinguishable to any caller of it. This function
    is that query's actual logic, factored out so _get_decisions can wrap
    it (preserving its exact existing behavior for its 4 pre-existing
    callers) while vault_overview_service calls this one directly and
    lets a real failure propagate as an exception.

    `before` is a stable compound cursor ("<created_at>|<id>", as
    previously returned by _get_decisions_page's next_cursor) — several
    decisions can share the exact same created_at (manual batch entry,
    quick successive buy/sell logging), and filtering on created_at
    alone would risk skipping or repeating rows at a page boundary tie.
    A bare ISO string (no "|") is also accepted for forward
    compatibility."""
    db = get_supabase()
    q = (
        db.table("investment_decisions")
        .select("*")
        .eq("user_id", user_id)
    )
    if before:
        ts, sep, bid = before.partition("|")
        if sep and bid:
            q = q.or_(f"created_at.lt.{ts},and(created_at.eq.{ts},id.lt.{bid})")
        else:
            q = q.lt("created_at", ts)
    result = await run_query(
        q.order("created_at", desc=True).order("id", desc=True).limit(limit)
    )
    return result.data or []


async def _get_decisions(user_id: str, limit: int = 100, before: str | None = None) -> list[dict]:
    """Swallows any failure and returns [] — a real DB error has always
    been indistinguishable here from "user has no decision history" for
    this function's own callers (the /decisions route, bias analysis,
    the mentor bias context, monthly_report_service,
    investor_progress_service): a bug here must never surface as a
    broken journal/bias feature (2026-08-26 full-sweep audit). This
    contract is intentionally UNCHANGED by Fase C.1 — see
    _fetch_decisions_or_raise above for the one caller (Vault Overview)
    that needs the opposite: a real failure to actually propagate."""
    try:
        return await _fetch_decisions_or_raise(user_id, limit=limit, before=before)
    except Exception as exc:
        logger.error("_get_decisions(%s) failed: %s", user_id, exc)
        return []


async def _get_decisions_page(user_id: str, limit: int = 50, before: str | None = None) -> tuple[list[dict], str | None]:
    """Fase C — pagination wrapper around _get_decisions for the Vault
    Decisions view, matching investment_graph.py's (page, next_cursor)
    idiom. Kept separate from _get_decisions itself so every existing
    caller of that function (get_decisions route, bias analysis, the
    mentor bias context, monthly_report_service, investor_progress_service)
    keeps its exact current plain-list contract untouched."""
    rows = await _get_decisions(user_id, limit=limit, before=before)
    next_cursor = f"{rows[-1]['created_at']}|{rows[-1]['id']}" if len(rows) == limit else None
    return rows, next_cursor


async def _log_decision(user_id: str, decision: dict) -> dict:
    db = get_supabase()
    row = {
        "user_id":        user_id,
        "action":         decision.get("action", ""),          # buy|sell|hold|ignored_alert|acted_on_alert
        "ticker":         decision.get("ticker", ""),
        "price_at_action": decision.get("price_at_action"),
        "portfolio_value_at_action": decision.get("portfolio_value_at_action"),
        "trigger":        decision.get("trigger", ""),         # manual|alert|mentor|fomo|panic|research
        "notes":          decision.get("notes", ""),
        # Optional structured Q&A from the Oportunidades self-check quiz —
        # [{"question": "...", "answer": "..."}, ...]. None for every other
        # entry type (chat action chips, etc.), which never sets this key.
        "quiz_answers":   decision.get("quiz_answers"),
        # Optional reasoned thesis behind the decision — {"motivo":...,
        # "expectativa":..., "horizonte":..., "conviccion":...,
        # "invalidaria_la_tesis":...}. Only set when the user (or Arthur,
        # echoing what the user just said) actually states a reason —
        # never inferred/guessed. None for entries logged without one.
        "thesis":         decision.get("thesis"),
        "created_at":     datetime.utcnow().isoformat(),
    }
    result = await run_query(db.table("investment_decisions").insert(row))
    new_row = result.data[0] if result.data else row

    # Nuvos Vault, D.7.2-II — direct capture, awaited (not fire-and-forget):
    # a failure here is visible within this request instead of an orphaned
    # task, and never breaks the decision itself (log_vault_event never
    # raises). Uses the same dedup_key as reconcile_investment_decisions so
    # whichever path writes first, the other is a safe no-op upsert, never
    # a duplicate Timeline entry. Deliberately excludes notes/thesis/
    # quiz_answers — free text the user typed, potentially sensitive
    # reasoning — same exclusion the reconciler already applies.
    decision_id = new_row.get("id")
    if decision_id:
        from app.services.vault_events_service import log_vault_event
        await log_vault_event(
            user_id,
            event_type="investment_decision_logged",
            title=f"Decisión registrada: {row['action']} {row['ticker']}",
            source_module="decisions",
            entity_type="investment_decision",
            entity_id=decision_id,
            ticker=row["ticker"],
            metadata={"action": row["action"], "trigger": row["trigger"]},
            occurred_at=row.get("created_at"),
            dedup_key=f"investment_decisions:{decision_id}",
        )
    return new_row


@router.post("/log")
async def log_decision(
    request: dict,
    user_id: str = Depends(get_current_user_id),
):
    """Log an investment decision to the diary."""
    required = ("action", "ticker")
    if not all(request.get(f) for f in required):
        raise HTTPException(status_code=400, detail="action y ticker son requeridos")

    try:
        row = await _log_decision(user_id, request)
        # Invalidate bias cache so next call re-analyzes
        cache_key = f"biases:{user_id}"
        cache_set(cache_key, None, ttl=1)
        return {"ok": True, "decision": row}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error al guardar decisión: {str(e)}")


@router.get("")
async def get_decisions(
    limit: int = 50,
    user_id: str = Depends(get_current_user_id),
):
    """Return the user's decision diary."""
    decisions = await _get_decisions(user_id, limit=limit)
    return {"decisions": decisions, "total": len(decisions)}


@router.get("/biases")
async def get_bias_analysis(
    user_id: str = Depends(get_current_user_id),
):
    """AI analysis of behavioral biases from decision history."""
    cache_key = f"biases:{user_id}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    decisions = await _get_decisions(user_id, limit=100)
    if len(decisions) < 3:
        return {
            "total_decisions": len(decisions),
            "message": "Necesitas al menos 3 decisiones registradas para detectar patrones.",
            "biases_detected": [],
            "strengths": [],
        }

    profile  = _get_user_profile(user_id)
    analysis = await ai_service.analyze_decision_biases(decisions, profile)
    analysis["generated_at"] = datetime.utcnow().isoformat()
    cache_set(cache_key, analysis, ttl=_TTL_BIAS)
    return analysis


@router.delete("/{decision_id}")
async def delete_decision(decision_id: str, user_id: str = Depends(get_current_user_id)):
    """Privacy control for 'Tu Memoria' — a user must be able to see and
    delete anything Nuvos remembers about their investing behavior, not just
    have it explained to them in a legal disclaimer. Scoped to user_id so a
    user can only ever delete their own entries."""
    db = get_supabase()
    await run_query(
        db.table("investment_decisions").delete()
        .eq("id", decision_id).eq("user_id", user_id)
    )
    cache_set(f"biases:{user_id}", None, ttl=1)
    return {"ok": True}


@router.delete("")
async def delete_all_decisions(user_id: str = Depends(get_current_user_id)):
    """Clears the entire decision journal for this user — the 'forget me'
    control for this specific memory, distinct from full account deletion."""
    db = get_supabase()
    await run_query(db.table("investment_decisions").delete().eq("user_id", user_id))
    cache_set(f"biases:{user_id}", None, ttl=1)
    return {"ok": True}


async def get_bias_context_for_mentor(user_id: str) -> str | None:
    """Compact bias/strength summary for injection into Arthur's dynamic
    system prompt addendum. Reuses the exact same cache key/TTL as
    GET /decisions/biases (`biases:{user_id}`, 1h) so a chat message never
    triggers a second, redundant Claude call within the same hour — whichever
    of the two (this or the profile screen) is hit first pays the real cost,
    the other just reads the cache.
    Returns None when there's not enough history yet, so a brand-new user's
    prompt stays exactly as small as it was before this feature existed."""
    cache_key = f"biases:{user_id}"
    cached = cache_get(cache_key)
    if cached is None:
        decisions = await _get_decisions(user_id, limit=100)
        if len(decisions) < 3:
            return None
        try:
            profile = _get_user_profile(user_id)
            cached = await ai_service.analyze_decision_biases(decisions, profile)
            cached["generated_at"] = datetime.utcnow().isoformat()
            cache_set(cache_key, cached, ttl=_TTL_BIAS)
        except Exception:
            return None

    if not cached:
        return None
    biases = cached.get("biases_detected") or []
    strengths = cached.get("strengths") or []
    if not biases and not strengths:
        return None

    lines = ["## 🧠 SESGOS Y FORTALEZAS DETECTADAS (evidencia real de su historial, no genérico)"]
    for b in biases[:2]:
        lines.append(f"- Sesgo real detectado: {b.get('name')} ({b.get('severity')}) — {b.get('description')}")
    for s in strengths[:2]:
        lines.append(f"- Fortaleza real detectada: {s.get('name')} — {s.get('description')}")
    return "\n".join(lines)
