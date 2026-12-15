# Perfil — Rendimientos anuales del usuario.
# SQL: ver backend/migrations/131_user_annual_returns.sql (aplicada a
# producción, 2026-12-15).
#
# Solo requiere sesión real autenticada (get_current_user_id) — cualquier
# usuario puede guardar/editar/borrar SU PROPIO historial de rendimientos
# anuales, nunca el de otro. user_id nunca viaja en el payload del
# cliente, solo se deriva del token verificado.
#
# Diego, 2026-12-15 (segunda vuelta): el año EN CURSO nunca se carga a
# mano — se calcula en vivo (annual_returns_service.get_live_ytd_return,
# el mismo YTD real que /portfolio y Wrapped ya muestran) y se va
# moviendo solo conforme pasa el año. Si el usuario no tiene posiciones
# abiertas (nada que calcular), sí se le permite cargarlo a mano como
# antes — nunca lo dejamos sin poder registrar su año actual.

from fastapi import APIRouter, Depends, HTTPException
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
        "source": row.get("source", "manual"),
    }


async def _response(user_id: str) -> dict:
    rows = await svc.list_returns_with_live(user_id)
    return {
        "returns": [_serialize_row(r) for r in rows],
        "stats": svc.compute_stats(rows),
    }


@router.get("")
async def get_my_annual_returns(user_id: str = Depends(get_current_user_id)):
    return await _response(user_id)


@router.put("/{year}")
async def save_my_annual_return(
    year: int,
    payload: AnnualReturnPayload,
    user_id: str = Depends(get_current_user_id),
):
    if year == svc.current_year():
        live_pct = await svc.get_live_ytd_return(user_id)
        if live_pct is not None:
            raise HTTPException(
                status_code=400,
                detail="El año en curso se actualiza automáticamente con el rendimiento real (YTD) de tu portafolio.",
            )
    await svc.upsert_return(user_id, year, payload.return_pct, payload.note)
    return await _response(user_id)


@router.delete("/{year}")
async def delete_my_annual_return(
    year: int,
    user_id: str = Depends(get_current_user_id),
):
    if year == svc.current_year():
        live_pct = await svc.get_live_ytd_return(user_id)
        if live_pct is not None:
            raise HTTPException(
                status_code=400,
                detail="El año en curso se actualiza automáticamente con el rendimiento real (YTD) de tu portafolio.",
            )
    await svc.delete_return(user_id, year)
    return await _response(user_id)
