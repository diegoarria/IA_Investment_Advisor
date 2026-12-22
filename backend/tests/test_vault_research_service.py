"""Nuvos Vault — Fase C, Research. Confirms the three-way separation the
authorization requires: personal thesis/history vs. global Nuvos draft/
valuation vs. my saved documents — never merging or mislabeling one as
another, and never attributing global content to a specific user.

Mocks each underlying service function directly (AsyncMock) rather than
a fake Supabase double, since get_research_detail's whole job is
orchestrating already-tested functions from other modules — this test
verifies the ORCHESTRATION, not those functions' own query logic (which
has its own test coverage elsewhere)."""
import asyncio
from unittest.mock import AsyncMock, patch

import app.services.vault_research_service as svc

USER_A = "user-a"


def _run(coro):
    return asyncio.run(coro)


def test_detail_keeps_personal_and_global_content_under_separate_keys():
    with patch.object(svc.thesis_engine, "get_user_current_thesis", new=AsyncMock(return_value={"id": "t1", "thesis_summary": "mi tesis"})), \
         patch.object(svc.thesis_engine, "get_user_thesis_history", new=AsyncMock(return_value=[{"id": "t1", "version": 1}])), \
         patch.object(svc.thesis_engine, "get_thesis_draft", new=AsyncMock(return_value={"ticker": "AAPL", "thesis_summary": "borrador global de Nuvos"})), \
         patch.object(svc.company_valuation_service, "get_persisted_valuation", new=AsyncMock(return_value={"ticker": "AAPL", "fair_value": 200})), \
         patch.object(svc.library_routes, "get_items_for_ticker", new=AsyncMock(return_value=[{"id": "doc1", "title": "mi nota"}])), \
         patch.object(svc, "_count_thesis_versions", new=AsyncMock(return_value=1)):
        result = _run(svc.get_research_detail(USER_A, "aapl"))

    assert result["ticker"] == "AAPL"
    assert result["my_thesis"]["thesis_summary"] == "mi tesis"
    assert result["nuvos_draft"]["thesis_summary"] == "borrador global de Nuvos"
    # the global draft must never leak into my_thesis or vice versa
    assert result["my_thesis"] != result["nuvos_draft"]
    assert result["valuation"]["fair_value"] == 200
    assert result["saved_documents"] == [{"id": "doc1", "title": "mi nota"}]
    assert result["thesis_history_total"] == 1


def test_detail_when_user_has_no_personal_thesis_still_returns_global_data():
    """No invented relationship: the user having no personal thesis for a
    ticker must not block or fabricate access to Nuvos's own global
    draft/valuation for that same ticker."""
    with patch.object(svc.thesis_engine, "get_user_current_thesis", new=AsyncMock(return_value=None)), \
         patch.object(svc.thesis_engine, "get_user_thesis_history", new=AsyncMock(return_value=[])), \
         patch.object(svc.thesis_engine, "get_thesis_draft", new=AsyncMock(return_value={"ticker": "MSFT"})), \
         patch.object(svc.company_valuation_service, "get_persisted_valuation", new=AsyncMock(return_value=None)), \
         patch.object(svc.library_routes, "get_items_for_ticker", new=AsyncMock(return_value=[])), \
         patch.object(svc, "_count_thesis_versions", new=AsyncMock(return_value=0)):
        result = _run(svc.get_research_detail(USER_A, "msft"))

    assert result["my_thesis"] is None
    assert result["nuvos_draft"]["ticker"] == "MSFT"
    assert result["thesis_history"] == []
    assert result["thesis_history_total"] == 0


def test_empty_user_id_never_calls_any_source(monkeypatch):
    """Defense in depth: even if a caller slipped through with an empty
    user_id, this must short-circuit rather than issuing any query."""
    called = []
    monkeypatch.setattr(svc.thesis_engine, "get_user_current_thesis", AsyncMock(side_effect=lambda *a, **k: called.append(1)))
    result = _run(svc.get_research_detail("", "AAPL"))
    assert called == []
    assert result["my_thesis"] is None


def test_overview_delegates_to_get_all_user_current_theses_with_limit():
    with patch.object(svc.thesis_engine, "get_all_user_current_theses", new=AsyncMock(return_value=[{"ticker": "AAPL"}])) as m:
        result = _run(svc.get_research_overview(USER_A, limit=3))
    m.assert_awaited_once_with(USER_A, limit=3)
    assert result == [{"ticker": "AAPL"}]
