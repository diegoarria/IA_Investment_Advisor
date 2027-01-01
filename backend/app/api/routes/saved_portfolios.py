# Nuvos Plus — saved hypothetical portfolios (Fase 1 of the Portfolio
# Builder / Hypothetical Portfolios initiative, Diego 2027-01-01 approval —
# see docs/NUVOS_PLUS_PORTFOLIO_BUILDER_ARCHITECTURE_PROPOSAL.md).
#
# Scope: this table/router ONLY ever holds hypothetical (what-if) weight
# allocations a user builds and names in Strategy Lab. The user's REAL
# portfolio lives exclusively in `user_portfolio` (sync.py) — nothing here
# reads or writes that table, and nothing here ever changes real positions.
#
# No premium gate here, matching the rest of the portfolio_exposure family
# today (see portfolio_exposure.py's Fase 8C header comment: "no Nuvos Plus
# subscription for now — ship what's built as free for every authenticated
# user, decide monetization later"). If Diego decides to gate Strategy
# Lab/Portfolio X-Ray to Premium later, this router should follow the same
# decision, not introduce its own exception.
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from app.api.deps import get_current_user_id
from app.core.database import get_supabase, run_query
from app.services.portfolio_exposure.strategy_simulator import (
    _REBALANCE_FREQUENCIES,
    _SIMULATOR_PERIOD_YEARS,
)

router = APIRouter(prefix="/saved-portfolios", tags=["saved-portfolios"])

MAX_SAVED_PORTFOLIOS = 10
_WEIGHT_SUM_TOLERANCE_PCT = 0.5  # transparent validation, never silent rescale server-side
_NAME_MAX_LEN = 50


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _validate_allocations(raw: object) -> list[dict]:
    """Normalize + validate a client-supplied allocations list. Raises
    HTTPException(422) with a message the client can show directly — this
    never silently re-normalizes weights that don't sum to 100, per Diego's
    explicit "validación transparente de ponderaciones" requirement. The
    client (Portfolio Builder) is responsible for rescaling during editing;
    this is the server-side backstop that refuses to persist a broken
    configuration, not a second place that quietly fixes it."""
    if not isinstance(raw, list) or not raw:
        raise HTTPException(status_code=422, detail="allocations debe ser una lista no vacía de {ticker, weight_pct}.")

    normalized: list[dict] = []
    seen_tickers: set[str] = set()
    total = 0.0
    for item in raw:
        if not isinstance(item, dict):
            raise HTTPException(status_code=422, detail="Cada asignación debe ser un objeto {ticker, weight_pct}.")
        ticker = str(item.get("ticker") or "").strip().upper()
        weight_pct = item.get("weight_pct")
        if not ticker:
            raise HTTPException(status_code=422, detail="Cada asignación necesita un ticker.")
        if ticker in seen_tickers:
            raise HTTPException(status_code=422, detail=f"Ticker duplicado: {ticker}.")
        try:
            weight_pct = float(weight_pct)
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail=f"{ticker}: weight_pct debe ser numérico.")
        if weight_pct <= 0:
            raise HTTPException(status_code=422, detail=f"{ticker}: weight_pct debe ser mayor a 0.")
        seen_tickers.add(ticker)
        total += weight_pct
        normalized.append({"ticker": ticker, "weight_pct": round(weight_pct, 4)})

    if abs(total - 100.0) > _WEIGHT_SUM_TOLERANCE_PCT:
        raise HTTPException(
            status_code=422,
            detail=f"Las ponderaciones suman {total:.2f}%, deben sumar 100% (±{_WEIGHT_SUM_TOLERANCE_PCT}%).",
        )
    return normalized


def _validate_optional_fields(body: dict) -> dict:
    """period/rebalance_frequency reuse the EXACT same valid sets Strategy
    Lab's simulator already enforces (`strategy_simulator.py`) — never a
    second, independently-maintained list of valid values."""
    period = body.get("period")
    if period is not None and period not in _SIMULATOR_PERIOD_YEARS:
        raise HTTPException(status_code=422, detail=f"period inválido — válidos: {sorted(_SIMULATOR_PERIOD_YEARS)}.")

    rebalance_frequency = body.get("rebalance_frequency")
    if rebalance_frequency is not None and rebalance_frequency not in _REBALANCE_FREQUENCIES:
        raise HTTPException(status_code=422, detail=f"rebalance_frequency inválido — válidos: {sorted(_REBALANCE_FREQUENCIES)}.")

    initial_capital = body.get("initial_capital")
    if initial_capital is not None:
        try:
            initial_capital = float(initial_capital)
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="initial_capital debe ser numérico.")
        if initial_capital < 0:
            raise HTTPException(status_code=422, detail="initial_capital no puede ser negativo.")

    monthly_contribution = body.get("monthly_contribution")
    if monthly_contribution is not None:
        try:
            monthly_contribution = float(monthly_contribution)
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail="monthly_contribution debe ser numérico.")
        if monthly_contribution < 0:
            raise HTTPException(status_code=422, detail="monthly_contribution no puede ser negativo.")

    return {
        "period": period,
        "rebalance_frequency": rebalance_frequency,
        "initial_capital": initial_capital,
        "monthly_contribution": monthly_contribution,
    }


def _serialize(row: dict) -> dict:
    return {
        "portfolio_key": row["portfolio_key"],
        "name": row["name"],
        "allocations": row["allocations"],
        "initial_capital": row.get("initial_capital"),
        "monthly_contribution": row.get("monthly_contribution"),
        "period": row.get("period"),
        "rebalance_frequency": row.get("rebalance_frequency"),
        "created_at": row.get("created_at"),
        "updated_at": row.get("updated_at"),
    }


@router.get("")
async def list_saved_portfolios(user_id: str = Depends(get_current_user_id)):
    """List every hypothetical portfolio this user has saved, most recently
    updated first. Capped at MAX_SAVED_PORTFOLIOS by construction (enforced
    on create), so this is always a small, cheap read."""
    db = get_supabase()
    res = await run_query(
        db.table("saved_portfolios").select("*").eq("user_id", user_id).order("updated_at", desc=True)
    )
    return [_serialize(row) for row in (res.data or [])]


@router.get("/{portfolio_key}")
async def get_saved_portfolio(portfolio_key: str, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    res = await run_query(
        db.table("saved_portfolios").select("*").eq("user_id", user_id).eq("portfolio_key", portfolio_key)
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Portafolio guardado no encontrado.")
    return _serialize(res.data[0])


@router.post("")
async def create_saved_portfolio(body: dict, user_id: str = Depends(get_current_user_id)):
    name = (body.get("name") or "").strip()[:_NAME_MAX_LEN]
    if not name:
        raise HTTPException(status_code=400, detail="El nombre no puede estar vacío.")

    allocations = _validate_allocations(body.get("allocations"))
    optional = _validate_optional_fields(body)

    db = get_supabase()
    existing = await run_query(db.table("saved_portfolios").select("portfolio_key").eq("user_id", user_id))
    if len(existing.data or []) >= MAX_SAVED_PORTFOLIOS:
        raise HTTPException(status_code=400, detail=f"Máximo {MAX_SAVED_PORTFOLIOS} portafolios guardados por cuenta.")

    portfolio_key = str(uuid.uuid4())
    now = _now()
    row = {
        "user_id": user_id,
        "portfolio_key": portfolio_key,
        "name": name,
        "allocations": allocations,
        "created_at": now,
        "updated_at": now,
        **optional,
    }
    await run_query(db.table("saved_portfolios").insert(row))
    return _serialize(row)


@router.patch("/{portfolio_key}")
async def update_saved_portfolio(portfolio_key: str, body: dict, user_id: str = Depends(get_current_user_id)):
    """Partial update — only fields present in the body are changed. Renaming,
    editing allocations, or tweaking simulation config are all the same
    endpoint; none of them ever touch `user_portfolio`."""
    db = get_supabase()
    existing = await run_query(
        db.table("saved_portfolios").select("*").eq("user_id", user_id).eq("portfolio_key", portfolio_key)
    )
    if not existing.data:
        raise HTTPException(status_code=404, detail="Portafolio guardado no encontrado.")

    update: dict = {"updated_at": _now()}
    if "name" in body:
        name = (body.get("name") or "").strip()[:_NAME_MAX_LEN]
        if not name:
            raise HTTPException(status_code=400, detail="El nombre no puede estar vacío.")
        update["name"] = name
    if "allocations" in body:
        update["allocations"] = _validate_allocations(body.get("allocations"))
    if any(k in body for k in ("period", "rebalance_frequency", "initial_capital", "monthly_contribution")):
        merged = {**existing.data[0], **body}
        update.update(_validate_optional_fields(merged))

    await run_query(
        db.table("saved_portfolios").update(update).eq("user_id", user_id).eq("portfolio_key", portfolio_key)
    )
    return _serialize({**existing.data[0], **update})


@router.post("/{portfolio_key}/duplicate")
async def duplicate_saved_portfolio(portfolio_key: str, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    existing = await run_query(
        db.table("saved_portfolios").select("*").eq("user_id", user_id).eq("portfolio_key", portfolio_key)
    )
    if not existing.data:
        raise HTTPException(status_code=404, detail="Portafolio guardado no encontrado.")

    count = await run_query(db.table("saved_portfolios").select("portfolio_key").eq("user_id", user_id))
    if len(count.data or []) >= MAX_SAVED_PORTFOLIOS:
        raise HTTPException(status_code=400, detail=f"Máximo {MAX_SAVED_PORTFOLIOS} portafolios guardados por cuenta.")

    source = existing.data[0]
    now = _now()
    new_row = {
        **source,
        "portfolio_key": str(uuid.uuid4()),
        "name": f"{source['name']} (copia)"[:_NAME_MAX_LEN],
        "created_at": now,
        "updated_at": now,
    }
    await run_query(db.table("saved_portfolios").insert(new_row))
    return _serialize(new_row)


@router.delete("/{portfolio_key}")
async def delete_saved_portfolio(portfolio_key: str, user_id: str = Depends(get_current_user_id)):
    """Idempotent, same convention as watchlist's DELETE — a portfolio
    that's already gone is still "not saved" either way."""
    db = get_supabase()
    await run_query(
        db.table("saved_portfolios").delete().eq("user_id", user_id).eq("portfolio_key", portfolio_key)
    )
    return {"deleted": portfolio_key}
