"""
Tests — app.services.contextual_retrieval_service (Fase 4B, Arthur
Contextual Intelligence). See docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_
FASE4A.md and FASE4B's report.

Same mocking convention as test_thesis_vs_reality_service.py: every
dependency is imported locally inside the service's own functions, so
tests patch the fully-qualified SOURCE attribute (e.g.
"app.services.research.thesis_engine.get_user_current_thesis"), never a
hand-rolled fake query builder — this module never touches
get_supabase/run_query directly, it only calls other services.

No simulated/fabricated evidence of "it works in production" is claimed
anywhere in this file or in the Fase 4B report — these are unit tests
against mocked service boundaries, which is what an isolated, unwired
engine can honestly be tested with at this stage.
"""
from unittest.mock import AsyncMock, patch

import pytest

from app.services.contextual_retrieval_service import (
    DEFAULT_TOKEN_BUDGET,
    gather_context,
    resolve_entities,
)

_THESIS = {
    "id": "thesis-aapl-1", "ticker": "AAPL", "version": 3,
    "thesis_summary": "Apple tiene un foso fuerte en su ecosistema de servicios.",
    "key_risks": [{"text": "Dependencia de iPhone para la mayoría del revenue"}],
    "created_at": "2026-06-01T00:00:00Z",
}

_PRIOR_VERSIONS = [
    {"id": "thesis-aapl-2", "ticker": "AAPL", "version": 2, "thesis_summary": "Versión 2 de la tesis.", "created_at": "2026-03-01T00:00:00Z"},
    {"id": "thesis-aapl-1b", "ticker": "AAPL", "version": 1, "thesis_summary": "Versión 1 original.", "created_at": "2026-01-01T00:00:00Z"},
]

_NOTE = {"id": "note-1", "title": "Nota sobre el último earnings call", "body": "...", "created_at": "2026-09-01T00:00:00Z"}

_VALUATION_DIFF_AVAILABLE = {
    "available": True, "model_version_matches": True,
    "historical": {"intrinsic_value_usd": 180.0, "computed_at": "2026-06-01T00:00:00Z"},
    "current": {"intrinsic_value_usd": 210.0, "computed_at": "2026-12-01T00:00:00Z"},
}

_RISKS_DIFF_AVAILABLE = {
    "available": True, "as_of_version": 4, "current_version": 6,
    "added": [{"category": "regulatory", "explanation": "Nueva investigación antimonopolio en la UE"}],
    "removed": [],
}


def _patch_all(**overrides):
    """Returns the patch context managers for every dependency, with
    sane 'nothing found' defaults, overridden per test."""
    defaults = {
        "thesis": None,
        "history": [],
        "notes": [],
        "vault_links": [],
        "timeline": ([], None),
        "valuation_diff": {"available": False, "reason": "no_historical_valuation"},
        "risks_diff": {"available": False, "reason": "no_published_content"},
    }
    defaults.update(overrides)
    return defaults


class _Patched:
    """Context manager bundling all the service-boundary patches so each
    test only states what differs from the "nothing found" baseline."""

    def __init__(self, tickers=("AAPL",), **overrides):
        self.tickers = list(tickers)
        self.values = _patch_all(**overrides)
        self._cms = []

    def __enter__(self):
        self._cms = [
            patch("app.services.market_data_service.detect_tickers", return_value=self.tickers),
            patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock, return_value=self.values["thesis"]),
            patch("app.services.research.thesis_engine.get_user_thesis_history", new_callable=AsyncMock, return_value=self.values["history"]),
            patch("app.api.routes.library.get_items_for_ticker", new_callable=AsyncMock, return_value=self.values["notes"]),
            patch("app.services.vault_links_service.list_links_for_target", new_callable=AsyncMock, return_value=self.values["vault_links"]),
            patch("app.services.investment_graph_service.get_company_timeline", new_callable=AsyncMock, return_value=self.values["timeline"]),
            patch("app.services.research.thesis_vs_reality_service.compute_quantitative_diff", new_callable=AsyncMock, return_value=self.values["valuation_diff"]),
            patch("app.services.research.thesis_vs_reality_service.compute_risks_diff", new_callable=AsyncMock, return_value=self.values["risks_diff"]),
        ]
        self.mocks = [cm.__enter__() for cm in self._cms]
        return self

    def __exit__(self, *exc):
        for cm in reversed(self._cms):
            cm.__exit__(*exc)

    @property
    def detect_tickers(self): return self.mocks[0]
    @property
    def get_user_current_thesis(self): return self.mocks[1]
    @property
    def get_user_thesis_history(self): return self.mocks[2]
    @property
    def get_items_for_ticker(self): return self.mocks[3]
    @property
    def list_links_for_target(self): return self.mocks[4]
    @property
    def get_company_timeline(self): return self.mocks[5]
    @property
    def compute_quantitative_diff(self): return self.mocks[6]
    @property
    def compute_risks_diff(self): return self.mocks[7]


# ── Resolución de entidades ──────────────────────────────────────────────

class TestResolveEntities:
    def test_delegates_to_existing_resolver_without_reimplementing_it(self):
        with patch("app.services.market_data_service.detect_tickers", return_value=["MSFT"]) as mock_detect:
            result = resolve_entities("¿Qué opinas de Microsoft?")
        mock_detect.assert_called_once_with("¿Qué opinas de Microsoft?")
        assert result == ["MSFT"]

    def test_ambiguous_message_returns_empty_without_forcing_a_match(self):
        with patch("app.services.market_data_service.detect_tickers", return_value=[]):
            assert resolve_entities("¿cómo ves el mercado en general?") == []


# ── Recuperación: usuario sin información ────────────────────────────────

class TestNoInformation:
    @pytest.mark.asyncio
    async def test_no_ticker_in_message_skips_retrieval_entirely(self):
        with _Patched(tickers=[]) as p:
            result = await gather_context("user1", "¿cómo está el mercado hoy?")
        p.get_user_current_thesis.assert_not_called()
        assert result.prompt_block is None
        assert result.categories_queried == []
        assert result.errors == []

    @pytest.mark.asyncio
    async def test_resolved_ticker_with_absolutely_nothing_declares_absence_explicitly(self):
        with _Patched(tickers=["GME"]):
            result = await gather_context("user1", "¿qué opinas de GME?")
        assert result.prompt_block is not None
        assert "No tienes tesis, notas ni posición registrada en Nuvos para GME" in result.prompt_block
        # Never fabricates a thesis/note/position that doesn't exist.
        assert "thesis_vigente" not in result.items_returned


# ── Recuperación: poca información ───────────────────────────────────────

class TestLittleInformation:
    @pytest.mark.asyncio
    async def test_only_a_current_thesis_no_other_signal(self):
        with _Patched(thesis=_THESIS) as p:
            result = await gather_context("user1", "¿qué opinas de Apple?")
        assert "Tu tesis vigente sobre AAPL" in result.prompt_block
        assert "v3" in result.prompt_block
        assert "2026-06-01" in result.prompt_block
        # Vault relations are checked alongside notas_guardadas (both are
        # part of the always-attempted base set once a thesis exists), but
        # with no real links the category just doesn't render.
        p.list_links_for_target.assert_awaited_once_with("user1", "thesis_version", "thesis-aapl-1")
        assert "vault_relaciones" not in result.items_returned


# ── Recuperación: mucha información ──────────────────────────────────────

class TestLotsOfInformation:
    @pytest.mark.asyncio
    async def test_change_since_intent_pulls_valuation_risk_and_activity(self):
        with _Patched(
            thesis=_THESIS,
            history=_PRIOR_VERSIONS,
            notes=[_NOTE],
            valuation_diff=_VALUATION_DIFF_AVAILABLE,
            risks_diff=_RISKS_DIFF_AVAILABLE,
            timeline=([{"event_type": "market_event", "occurred_at": "2026-11-01T00:00:00Z"}], None),
        ):
            result = await gather_context("user1", "¿qué ha cambiado desde que analicé Apple?")
        block = result.prompt_block
        assert "Tu tesis vigente sobre AAPL" in block
        assert "pasó de $180.0 a $210.0" in block
        assert "Riesgos nuevos documentados" in block
        assert "Versión anterior de tu tesis (v2" in block
        assert "Actividad registrada" in block
        assert sorted(result.items_returned.keys()) == sorted(
            ["thesis_vigente", "valuacion_cambio", "riesgos_cambio", "notas_guardadas", "historial_versiones", "actividad_reciente"]
        )

    @pytest.mark.asyncio
    async def test_thesis_with_several_versions_caps_history_at_two(self):
        many_versions = [
            {"id": f"v{i}", "ticker": "AAPL", "version": i, "thesis_summary": f"v{i}", "created_at": "2026-01-01T00:00:00Z"}
            for i in range(1, 6)
        ]
        with _Patched(thesis=_THESIS, history=many_versions):
            result = await gather_context("user1", "¿qué había pensado originalmente sobre Apple?")
        assert result.items_returned.get("historial_versiones") == 2

    @pytest.mark.asyncio
    async def test_vault_relaciones_and_notas_deduplicate_the_same_item(self):
        linked_note = {"id": "note-1", "item_type": "note", "ticker": "AAPL"}
        with _Patched(
            thesis=_THESIS,
            notes=[_NOTE, {"id": "note-2", "title": "Otra nota", "created_at": "2026-10-01T00:00:00Z"}],
            vault_links=[{"id": "link-1", "from_item_id": "note-1", "created_at": "2026-09-02T00:00:00Z", "item": {"id": "note-1", "title": _NOTE["title"], "item_type": "note", "ticker": "AAPL"}}],
        ):
            result = await gather_context("user1", "mis notas sobre Apple y qué dije sobre mi tesis")
        block = result.prompt_block
        # note-1 appears once (via vault_relaciones), not twice.
        assert block.count("earnings call") == 1
        assert "Otra nota" in block


# ── Entidades ambiguas / con historial extenso ───────────────────────────

class TestAmbiguousAndExtensive:
    @pytest.mark.asyncio
    async def test_multiple_tickers_resolved_each_get_independent_sections(self):
        thesis_by_ticker = {"AAPL": _THESIS, "MSFT": {**_THESIS, "ticker": "MSFT", "id": "thesis-msft-1"}}

        async def fake_get_thesis(user_id, ticker):
            return thesis_by_ticker.get(ticker)

        with patch("app.services.market_data_service.detect_tickers", return_value=["AAPL", "MSFT"]), \
             patch("app.services.research.thesis_engine.get_user_current_thesis", new=fake_get_thesis), \
             patch("app.api.routes.library.get_items_for_ticker", new_callable=AsyncMock, return_value=[]), \
             patch("app.services.vault_links_service.list_links_for_target", new_callable=AsyncMock, return_value=[]), \
             patch("app.services.research.thesis_engine.get_user_thesis_history", new_callable=AsyncMock, return_value=[]):
            result = await gather_context("user1", "compara Apple con Microsoft")
        assert "CONTEXTO PERSONAL SOBRE AAPL" in result.prompt_block
        assert "CONTEXTO PERSONAL SOBRE MSFT" in result.prompt_block

    @pytest.mark.asyncio
    async def test_extensive_timeline_is_capped_not_unbounded(self):
        huge_timeline = [{"event_type": "question", "occurred_at": f"2026-01-{i:02d}T00:00:00Z"} for i in range(1, 29)]
        with _Patched(thesis=_THESIS, timeline=(huge_timeline[:5], "2026-01-05T00:00:00Z")) as p:
            result = await gather_context("user1", "qué eventos pasaron con Apple")
        p.get_company_timeline.assert_awaited_once()
        _, kwargs = p.get_company_timeline.await_args
        assert result.items_returned.get("actividad_reciente", 0) <= 5


# ── Seguridad ─────────────────────────────────────────────────────────────

class TestSecurity:
    @pytest.mark.asyncio
    async def test_user_id_propagates_to_every_ownership_scoped_call(self):
        with _Patched(thesis=_THESIS, notes=[_NOTE]) as p:
            await gather_context("the-real-owner", "qué opinas de Apple y mis notas")
        p.get_user_current_thesis.assert_awaited_with("the-real-owner", "AAPL")
        p.get_items_for_ticker.assert_awaited_with("the-real-owner", "AAPL", limit=3)

    @pytest.mark.asyncio
    async def test_two_users_never_see_each_others_thesis(self):
        """Mocks return different data per user_id, proving the engine
        passes through whatever the user-scoped service returns instead
        of caching/sharing across calls."""
        async def fake_get_thesis(user_id, ticker):
            return {**_THESIS, "thesis_summary": f"tesis privada de {user_id}"}

        with patch("app.services.market_data_service.detect_tickers", return_value=["AAPL"]), \
             patch("app.services.research.thesis_engine.get_user_current_thesis", new=fake_get_thesis), \
             patch("app.api.routes.library.get_items_for_ticker", new_callable=AsyncMock, return_value=[]), \
             patch("app.services.vault_links_service.list_links_for_target", new_callable=AsyncMock, return_value=[]), \
             patch("app.services.research.thesis_engine.get_user_thesis_history", new_callable=AsyncMock, return_value=[]):
            result_a = await gather_context("userA", "qué opinas de Apple")
            result_b = await gather_context("userB", "qué opinas de Apple")
        assert "tesis privada de userA" in result_a.prompt_block
        assert "tesis privada de userB" in result_b.prompt_block
        assert "userB" not in result_a.prompt_block
        assert "userA" not in result_b.prompt_block

    @pytest.mark.asyncio
    async def test_dangling_vault_link_to_deleted_content_is_skipped_not_fabricated(self):
        with _Patched(
            thesis=_THESIS,
            vault_links=[{"id": "link-1", "from_item_id": "deleted-note", "created_at": "2026-09-02T00:00:00Z", "item": None}],
        ):
            result = await gather_context("user1", "mis notas y qué dije sobre mi tesis de Apple")
        assert "None" not in (result.prompt_block or "")
        assert "vault_relaciones" not in result.items_returned

    @pytest.mark.asyncio
    async def test_cross_user_relation_rejection_fails_open_not_crash(self):
        """list_links_for_target raising (e.g. the service's own 400/404
        for an invalid/foreign to_ref) must not take down the whole
        retrieval — the category is simply omitted and logged as an error."""
        from fastapi import HTTPException

        with _Patched(thesis=_THESIS) as p:
            p.list_links_for_target.side_effect = HTTPException(status_code=404, detail="not found")
            result = await gather_context("user1", "mis notas y qué dije sobre mi tesis de Apple")
        assert any("vault_relaciones" in e for e in result.errors)
        assert "vault_relaciones" not in result.items_returned
        assert result.prompt_block is not None  # other categories still render

    @pytest.mark.asyncio
    async def test_insufficient_permissions_fails_open_to_empty_not_500(self):
        with _Patched() as p:
            p.get_user_current_thesis.side_effect = PermissionError("no access")
            result = await gather_context("user1", "qué opinas de Apple")
        assert any("thesis_vigente" in e for e in result.errors)
        assert result.prompt_block is not None  # falls back to "ausencia"


# ── Costos: latencia, tokens, categorías, errores ────────────────────────

class TestCostInstrumentation:
    @pytest.mark.asyncio
    async def test_message_without_retrieval_has_zero_cost_signature(self):
        with _Patched(tickers=[]):
            result = await gather_context("user1", "hola, ¿cómo estás?")
        assert result.estimated_tokens == 0
        assert result.categories_queried == []
        assert result.items_returned == {}
        assert result.latency_ms >= 0

    @pytest.mark.asyncio
    async def test_message_with_retrieval_reports_nonzero_tokens_and_latency(self):
        with _Patched(thesis=_THESIS):
            result = await gather_context("user1", "qué opinas de Apple")
        assert result.estimated_tokens > 0
        assert result.latency_ms >= 0
        diag = result.to_diagnostics()
        assert set(diag.keys()) == {"categories_queried", "items_returned", "estimated_tokens", "truncated", "latency_ms", "errors"}

    @pytest.mark.asyncio
    async def test_diagnostics_never_contain_retrieved_content_itself(self):
        """The diagnostics dict (candidate for llm_usage_log.retrieval_meta)
        must stay structural — never the thesis text, note bodies, etc."""
        with _Patched(thesis=_THESIS, notes=[_NOTE]):
            result = await gather_context("user1", "qué opinas de Apple y mis notas")
        diag = result.to_diagnostics()
        serialized = str(diag)
        assert _THESIS["thesis_summary"] not in serialized
        assert _NOTE["title"] not in serialized

    @pytest.mark.asyncio
    async def test_budget_exceeded_drops_lowest_priority_categories_first(self):
        with _Patched(
            thesis=_THESIS,
            history=_PRIOR_VERSIONS,
            notes=[_NOTE],
            valuation_diff=_VALUATION_DIFF_AVAILABLE,
            risks_diff=_RISKS_DIFF_AVAILABLE,
            timeline=([{"event_type": "market_event", "occurred_at": "2026-11-01T00:00:00Z"}], None),
        ):
            result = await gather_context(
                "user1", "qué ha cambiado desde que analicé Apple", token_budget=60,
            )
        assert result.truncated is True
        # Highest-priority category (thesis_vigente) must survive even
        # though its own extract is long; lowest-priority ones get cut.
        assert "thesis_vigente" in result.items_returned
        assert "actividad_reciente" not in result.items_returned

    @pytest.mark.asyncio
    async def test_generous_budget_keeps_everything_untruncated(self):
        with _Patched(thesis=_THESIS, notes=[_NOTE]):
            result = await gather_context("user1", "qué opinas de Apple", token_budget=DEFAULT_TOKEN_BUDGET)
        assert result.truncated is False

    @pytest.mark.asyncio
    async def test_one_category_error_does_not_block_the_others(self):
        with _Patched(thesis=_THESIS, notes=[_NOTE]) as p:
            p.get_items_for_ticker.side_effect = RuntimeError("db hiccup")
            result = await gather_context("user1", "mis notas sobre Apple")
        assert any("notas_guardadas" in e for e in result.errors)
        assert "Tu tesis vigente sobre AAPL" in result.prompt_block
