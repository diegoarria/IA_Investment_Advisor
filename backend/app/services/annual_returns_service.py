# Perfil — Rendimientos anuales del usuario.
# SQL: ver backend/migrations/131_user_annual_returns.sql.
#
# get_fresh_supabase() (nunca el singleton get_supabase() compartido) —
# mismo motivo que radar_thesis_service.py: esta ruta corre después de
# Depends(get_current_user_id), que resuelve el token del request; usar
# el singleton compartido aquí arriesgaría la misma contaminación de
# sesión entre usuarios ya encontrada y corregida en
# qualitative_content_service.py. .eq("user_id", user_id) explícito en
# cada consulta es la defensa principal; la RLS de la migración 131 es
# la segunda capa.

from datetime import datetime, timezone

from fastapi import HTTPException

from app.core.database import get_fresh_supabase, run_query

_MIN_YEAR = 1950
_MAX_RETURN_PCT = 100_000.0   # generous ceiling — rejects obvious fat-finger/garbage input
_MIN_RETURN_PCT = -100.0      # a position can't lose more than 100% of its value


def _current_year() -> int:
    return datetime.now(timezone.utc).year


def _validate_year(year: int) -> int:
    try:
        y = int(year)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Año inválido")
    if y < _MIN_YEAR or y > _current_year():
        raise HTTPException(status_code=400, detail=f"El año debe estar entre {_MIN_YEAR} y {_current_year()}")
    return y


def _validate_return_pct(return_pct: float) -> float:
    try:
        r = float(return_pct)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Rendimiento inválido")
    if r != r or r in (float("inf"), float("-inf")):  # NaN/inf guard
        raise HTTPException(status_code=400, detail="Rendimiento inválido")
    if r < _MIN_RETURN_PCT or r > _MAX_RETURN_PCT:
        raise HTTPException(status_code=400, detail=f"El rendimiento debe estar entre {_MIN_RETURN_PCT}% y {_MAX_RETURN_PCT}%")
    return round(r, 3)


def _validate_note(note: str | None) -> str | None:
    if note is None:
        return None
    note = note.strip()
    if not note:
        return None
    return note[:280]


async def list_returns(user_id: str) -> list[dict]:
    db = get_fresh_supabase()
    res = await run_query(
        db.table("user_annual_returns").select("*").eq("user_id", user_id).order("year", desc=False)
    )
    return res.data or []


async def upsert_return(user_id: str, year: int, return_pct: float, note: str | None) -> dict:
    y = _validate_year(year)
    r = _validate_return_pct(return_pct)
    n = _validate_note(note)
    db = get_fresh_supabase()
    now = datetime.now(timezone.utc).isoformat()

    existing = await run_query(
        db.table("user_annual_returns").select("id").eq("user_id", user_id).eq("year", y).limit(1)
    )
    if existing.data:
        res = await run_query(
            db.table("user_annual_returns")
            .update({"return_pct": r, "note": n, "updated_at": now})
            .eq("user_id", user_id).eq("year", y)
        )
    else:
        res = await run_query(
            db.table("user_annual_returns").insert({
                "user_id": user_id, "year": y, "return_pct": r, "note": n,
                "created_at": now, "updated_at": now,
            })
        )
    rows = res.data or []
    if not rows:
        # Upsert race, or an UPDATE/INSERT whose RETURNING didn't come back —
        # re-read instead of trusting an empty response.
        reread = await run_query(
            db.table("user_annual_returns").select("*").eq("user_id", user_id).eq("year", y).limit(1)
        )
        if reread.data:
            return reread.data[0]
        raise HTTPException(status_code=500, detail="No se pudo guardar el rendimiento")
    return rows[0]


async def delete_return(user_id: str, year: int) -> None:
    y = _validate_year(year)
    db = get_fresh_supabase()
    await run_query(
        db.table("user_annual_returns").delete().eq("user_id", user_id).eq("year", y)
    )


def compute_stats(rows: list[dict]) -> dict:
    """Pure math over already-validated rows — no DB access. Reports BOTH
    the simple arithmetic average (what most people mean colloquially by
    "promedio") and the geometric mean / CAGR-equivalent (the honest
    answer to "what annual rate actually compounded my money over this
    period" — always <= the arithmetic mean whenever returns vary).
    Advisors consider the geometric mean the correct one to compound
    forward; surfacing both avoids silently picking a side."""
    if not rows:
        return {
            "count": 0, "first_year": None, "last_year": None, "years_span": 0,
            "simple_average_pct": None, "geometric_average_pct": None,
            "best_year": None, "worst_year": None, "total_compounded_growth_pct": None,
            "positive_years": 0, "negative_years": 0,
        }

    years = [int(r["year"]) for r in rows]
    pcts = [float(r["return_pct"]) for r in rows]

    simple_avg = sum(pcts) / len(pcts)

    growth_product = 1.0
    for p in pcts:
        growth_product *= (1.0 + p / 100.0)
    # growth_product can't go negative in practice since return_pct is
    # clamped to >= -100 (i.e. each factor is >= 0), but a 0 factor (a
    # -100% year) makes the geometric mean undefined past that point —
    # report it as None rather than crashing on a negative base to a
    # fractional power.
    n = len(pcts)
    if growth_product <= 0:
        geometric_avg = None
    else:
        geometric_avg = (growth_product ** (1.0 / n) - 1.0) * 100.0

    best = max(rows, key=lambda r: float(r["return_pct"]))
    worst = min(rows, key=lambda r: float(r["return_pct"]))

    return {
        "count": n,
        "first_year": min(years),
        "last_year": max(years),
        "years_span": max(years) - min(years) + 1,
        "simple_average_pct": round(simple_avg, 3),
        "geometric_average_pct": round(geometric_avg, 3) if geometric_avg is not None else None,
        "best_year": {"year": int(best["year"]), "return_pct": float(best["return_pct"])},
        "worst_year": {"year": int(worst["year"]), "return_pct": float(worst["return_pct"])},
        "total_compounded_growth_pct": round((growth_product - 1.0) * 100.0, 3) if growth_product > 0 else None,
        "positive_years": sum(1 for p in pcts if p > 0),
        "negative_years": sum(1 for p in pcts if p < 0),
    }
