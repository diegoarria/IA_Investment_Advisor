# Perfil — Rendimientos anuales del usuario.
# SQL: ver backend/migrations/131_user_annual_returns.sql (aplicada a
# producción, 2026-12-15).
#
# Solo requiere sesión real autenticada (get_current_user_id) — cualquier
# usuario puede guardar/editar/borrar SU PROPIO historial de rendimientos
# anuales, nunca el de otro. user_id nunca viaja en el payload del
# cliente, solo se deriva del token verificado.

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.api.deps import get_current_user_id
from app.services import annual_returns_service as svc

router = APIRouter(prefix="/annual-returns", tags=["annual-returns"])


class AnnualReturnPayload(BaseModel):
    return_pct: float
    note: str | None = Field(default=None, max_length=280)


def _serialize_row(row: dict) -> dict:
    return {
        "year": int(row["year"]),
        "return_pct": float(row["return_pct"]),
        "note": row.get("note"),
        "updated_at": row.get("updated_at"),
    }


@router.get("")
async def get_my_annual_returns(user_id: str = Depends(get_current_user_id)):
    rows = await svc.list_returns(user_id)
    return {
        "returns": [_serialize_row(r) for r in rows],
        "stats": svc.compute_stats(rows),
    }


@router.put("/{year}")
async def save_my_annual_return(
    year: int,
    payload: AnnualReturnPayload,
    user_id: str = Depends(get_current_user_id),
):
    await svc.upsert_return(user_id, year, payload.return_pct, payload.note)
    rows = await svc.list_returns(user_id)
    return {
        "returns": [_serialize_row(r) for r in rows],
        "stats": svc.compute_stats(rows),
    }


@router.delete("/{year}")
async def delete_my_annual_return(
    year: int,
    user_id: str = Depends(get_current_user_id),
):
    await svc.delete_return(user_id, year)
    rows = await svc.list_returns(user_id)
    return {
        "returns": [_serialize_row(r) for r in rows],
        "stats": svc.compute_stats(rows),
    }
