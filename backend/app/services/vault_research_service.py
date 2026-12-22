"""Nuvos Vault — Fase C, Research. Combines three genuinely different
sources per ticker without creating a new table or duplicating any of
their read logic:

  - user_investment_theses (PERSONAL, mine) — thesis_engine.
  - research_thesis_drafts (GLOBAL, Nuvos's own, not owned by anyone) —
    thesis_engine.get_thesis_draft.
  - company_valuations (GLOBAL, Nuvos's own DCF) — company_valuation_
    service.get_persisted_valuation.
  - library_items saved documents for that ticker (PERSONAL, mine) —
    library.get_items_for_ticker.

Every response keeps these four under separate, explicitly-named keys
(my_thesis / thesis_history vs. nuvos_draft / valuation) — a global
row is never merged into or presented as the user's own content."""
from typing import Optional

from app.api.routes import library as library_routes
from app.core.database import get_supabase, run_query
from app.services import company_valuation_service
from app.services.research import thesis_engine

# A personal thesis history is realistically small (a handful of real
# revisions a user makes to their own view of one ticker over years, not
# an unbounded log) — capped at the DB level via thesis_engine's own
# `limit` param (added for this phase) rather than fetched in full and
# sliced in Python. `thesis_history_total` still reports the TRUE total
# via a second, cheap query so the UI can show "+N más" honestly instead
# of silently truncating.
_HISTORY_DISPLAY_CAP = 20
_SAVED_DOCS_CAP = 10
_OVERVIEW_THESES_CAP = 10


async def get_research_overview(user_id: str, limit: int = _OVERVIEW_THESES_CAP) -> list[dict]:
    """Every ticker with a current personal thesis, most recent first —
    the Research tab's default (no-ticker) list view. Already scoped to
    user_id end-to-end by thesis_engine.get_all_user_current_theses."""
    if not user_id:
        return []
    return await thesis_engine.get_all_user_current_theses(user_id, limit=limit)


async def get_research_detail(user_id: str, ticker: str) -> dict:
    """Per-ticker Research detail. `nuvos_draft` and `valuation` are
    GLOBAL (same content any user would see for this ticker) — never
    filtered or scoped by user_id, and never presented as personal."""
    if not user_id or not ticker:
        return {
            "ticker": (ticker or "").upper(),
            "my_thesis": None,
            "thesis_history": [],
            "thesis_history_total": 0,
            "nuvos_draft": None,
            "valuation": None,
            "saved_documents": [],
        }
    ticker = ticker.upper()

    my_thesis = await thesis_engine.get_user_current_thesis(user_id, ticker)
    history = await thesis_engine.get_user_thesis_history(user_id, ticker, limit=_HISTORY_DISPLAY_CAP)
    history_total = await _count_thesis_versions(user_id, ticker)
    nuvos_draft = await thesis_engine.get_thesis_draft(ticker)
    valuation = await company_valuation_service.get_persisted_valuation(ticker)
    saved_documents = await library_routes.get_items_for_ticker(user_id, ticker, limit=_SAVED_DOCS_CAP)

    return {
        "ticker": ticker,
        "my_thesis": my_thesis,
        "thesis_history": history,
        "thesis_history_total": history_total,
        "nuvos_draft": nuvos_draft,
        "valuation": valuation,
        "saved_documents": saved_documents,
    }


async def _count_thesis_versions(user_id: str, ticker: str) -> int:
    """Exact row count via Postgres COUNT, not a full-row fetch — same
    count="exact" convention already used in wrapped.py/watchlist.py/
    smart_alerts_service.py — so thesis_history_total is honest even
    when thesis_history itself is capped at _HISTORY_DISPLAY_CAP."""
    db = get_supabase()
    res = await run_query(
        db.table("user_investment_theses")
        .select("id", count="exact")
        .eq("user_id", user_id)
        .eq("ticker", ticker)
    )
    return res.count or 0
