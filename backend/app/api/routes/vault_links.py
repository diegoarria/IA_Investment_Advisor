"""Nuvos Vault — relations between a saved library item and a thesis
version or a financial goal. See migration 133 and
docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE0.md for why this is
deliberately narrow in scope (no generic graph, no comparison target yet).

Like library.py and radar_thesis.py, user_id never travels in the request
body — it is derived only from the verified auth token."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_current_user_id
from app.services import vault_links_service as svc

router = APIRouter(prefix="/vault-links", tags=["vault-links"])


class VaultLinkCreate(BaseModel):
    from_item_id: str
    to_type: str
    to_ref: str


@router.post("", status_code=201)
async def create_vault_link(body: VaultLinkCreate, user_id: str = Depends(get_current_user_id)):
    return await svc.create_link(user_id, body.from_item_id, body.to_type, body.to_ref)


@router.get("/by-item/{item_id}")
async def list_vault_links(item_id: str, user_id: str = Depends(get_current_user_id)):
    return {"links": await svc.list_links_for_item(user_id, item_id)}


# Fase 2D — reverse lookup, powers "N notas vinculadas" on a thesis version
# or goal (Journal/Portfolio/Radar), registered before /{link_id} would
# ever matter since this is a distinct path shape, but kept here to read
# top-to-bottom with the other two list routes.
@router.get("/by-target")
async def list_vault_links_by_target(
    to_type: str, to_ref: str, user_id: str = Depends(get_current_user_id),
):
    return {"links": await svc.list_links_for_target(user_id, to_type, to_ref)}


@router.delete("/{link_id}")
async def delete_vault_link(link_id: str, user_id: str = Depends(get_current_user_id)):
    deleted = await svc.delete_link(user_id, link_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Vínculo no encontrado")
    return {"deleted": True}
