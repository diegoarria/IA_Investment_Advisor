"""Nuvos Vault, Fase B — the two direct-capture call sites authorized by
name in the Fase B scope: Research Engine (thesis creation/review) and
financial goal creation.

D.7.2-II adds two more direct-capture call sites, authorized separately:
investment_decision_logged (decisions.py's _log_decision) and
vault_item_saved (library.py's save_item). Both follow the exact same
shape as the two above — awaited, never fire-and-forget, using the same
dedup_key their own reconciler already uses so whichever path runs
first, the other is a safe no-op upsert.
"""
import asyncio
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.services.research.thesis_engine import create_thesis_version


def _run(coro):
    return asyncio.run(coro)


class TestThesisEngineCapture:
    def test_first_version_logs_thesis_created_not_reviewed(self):
        mock_db = MagicMock()
        with patch("app.core.database.get_supabase", return_value=mock_db), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock) as mock_log:
            mock_run.side_effect = [
                SimpleNamespace(data=[]),
                SimpleNamespace(data=[{"id": "t1", "version": 1, "parent_thesis_id": None}]),
            ]
            _run(create_thesis_version("user1", "AAPL", "Resumen privado de mi tesis", [], [], [], []))

        kwargs = mock_log.call_args
        assert kwargs.kwargs["event_type"] == "thesis_created"
        assert kwargs.kwargs["dedup_key"] == "user_investment_theses:t1"
        assert kwargs.kwargs["entity_id"] == "t1"
        assert kwargs.kwargs["ticker"] == "AAPL"
        # The thesis's own private content must never end up in the title.
        assert "Resumen privado de mi tesis" not in kwargs.kwargs["title"]

    def test_second_version_logs_thesis_reviewed(self):
        mock_db = MagicMock()
        prior = {"id": "t1", "version": 1}
        with patch("app.core.database.get_supabase", return_value=mock_db), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock) as mock_log:
            mock_run.side_effect = [
                SimpleNamespace(data=[prior]),
                SimpleNamespace(data=[{"id": "t2"}]),
                SimpleNamespace(data=[{"id": "t2", "version": 2, "parent_thesis_id": "t1"}]),
            ]
            _run(create_thesis_version("user1", "AAPL", "x", [], [], [], []))

        assert mock_log.call_args.kwargs["event_type"] == "thesis_reviewed"
        assert mock_log.call_args.kwargs["metadata"]["is_revision"] is True

    def test_a_logging_failure_never_breaks_thesis_creation(self):
        """log_vault_event itself already never raises (tested in
        test_vault_events_service.py) — this confirms the CALL SITE
        doesn't add its own fragile error handling that could break this
        invariant, by exercising the real (unmocked) log_vault_event
        against a db that raises."""
        mock_db = MagicMock()

        class _BoomDB:
            def table(self, _name):
                raise RuntimeError("vault_events table unreachable")

        with patch("app.core.database.get_supabase", return_value=mock_db), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.get_supabase", return_value=_BoomDB()):
            mock_run.side_effect = [
                SimpleNamespace(data=[]),
                SimpleNamespace(data=[{"id": "t1", "version": 1, "parent_thesis_id": None}]),
            ]
            result = _run(create_thesis_version("user1", "AAPL", "x", [], [], [], []))

        # The thesis itself was created successfully despite Vault logging
        # failing entirely.
        assert result["id"] == "t1"


class TestFinancialGoalCapture:
    def test_add_goal_logs_without_leaking_label(self):
        from app.api.routes.profile_financial import add_goal, GoalCreate

        mock_db = MagicMock()
        body = GoalCreate(goal_type="retirement", label="Mi número secreto de libertad financiera", target_usd=500000)
        with patch("app.api.routes.profile_financial.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile_financial.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock) as mock_log:
            mock_run.side_effect = [
                SimpleNamespace(data=[{"id": "g1"}]),  # insert
            ]
            _run(add_goal(body, user_id="user1"))

        kwargs = mock_log.call_args.kwargs
        assert kwargs["event_type"] == "financial_goal_created"
        assert kwargs["dedup_key"] == "user_financial_goals:g1"
        assert "Mi número secreto de libertad financiera" not in kwargs["title"]
        assert "500000" not in str(kwargs) and 500000 not in kwargs.get("metadata", {}).values()

    def test_add_goal_is_primary_resets_others_before_insert(self):
        """Not a Vault test, but confirms the Vault capture addition did
        not change add_goal's pre-existing is_primary reset behavior."""
        from app.api.routes.profile_financial import add_goal, GoalCreate

        mock_db = MagicMock()
        body = GoalCreate(goal_type="house", is_primary=True)
        with patch("app.api.routes.profile_financial.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile_financial.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock):
            mock_run.side_effect = [
                SimpleNamespace(data=[{"id": "g1"}]),  # UPDATE is_primary=False for others
                SimpleNamespace(data=[{"id": "g2"}]),  # INSERT
            ]
            result = _run(add_goal(body, user_id="user1"))
        assert result["id"] == "g2"


# ── D.7.2-II: investment_decision_logged (decisions.py) ─────────────────

class TestDecisionCapture:
    def test_log_decision_captures_with_the_same_dedup_key_as_the_reconciler(self):
        from app.api.routes.decisions import _log_decision

        mock_db = MagicMock()
        decision = {
            "action": "buy", "ticker": "AAPL", "trigger": "research",
            "notes": "Compré porque confío en el equipo directivo.",
            "thesis": {"motivo": "informacion muy privada"},
            "quiz_answers": [{"question": "q", "answer": "a"}],
        }
        with patch("app.api.routes.decisions.get_supabase", return_value=mock_db), \
             patch("app.api.routes.decisions.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock) as mock_log:
            mock_run.side_effect = [SimpleNamespace(data=[{"id": "d1", **decision}])]
            result = _run(_log_decision("user1", decision))

        assert result["id"] == "d1"
        kwargs = mock_log.call_args.kwargs
        assert kwargs["event_type"] == "investment_decision_logged"
        assert kwargs["entity_type"] == "investment_decision"
        assert kwargs["entity_id"] == "d1"
        assert kwargs["ticker"] == "AAPL"
        # Must match reconcile_investment_decisions' own dedup_key exactly,
        # or the two paths would create two rows instead of converging.
        assert kwargs["dedup_key"] == "investment_decisions:d1"
        assert kwargs["metadata"] == {"action": "buy", "trigger": "research"}
        # Free-text/sensitive fields must never leak into the Timeline row.
        assert "informacion muy privada" not in str(kwargs)
        assert "confío en el equipo directivo" not in str(kwargs)
        assert "q" not in str(kwargs.get("metadata"))

    def test_a_logging_failure_never_breaks_decision_logging(self):
        mock_db = MagicMock()
        decision = {"action": "sell", "ticker": "MSFT", "trigger": "manual"}

        class _BoomDB:
            def table(self, _name):
                raise RuntimeError("vault_events table unreachable")

        with patch("app.api.routes.decisions.get_supabase", return_value=mock_db), \
             patch("app.api.routes.decisions.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.services.vault_events_service.get_supabase", return_value=_BoomDB()):
            mock_run.side_effect = [SimpleNamespace(data=[{"id": "d2", **decision}])]
            from app.api.routes.decisions import _log_decision
            result = _run(_log_decision("user1", decision))

        # The decision itself was logged successfully despite Vault's own
        # logging failing entirely.
        assert result["id"] == "d2"


# ── D.7.2-II: vault_item_saved (library.py) ──────────────────────────────

class TestLibraryItemCapture:
    def test_save_item_captures_with_the_same_dedup_key_as_the_reconciler(self):
        from app.api.routes.library import save_item, LibraryItemCreate

        mock_db = MagicMock()
        body = LibraryItemCreate(
            item_type="note", title="Mi tesis sobre NVDA",
            body="contenido muy largo y privado", ticker="NVDA",
        )
        with patch("app.api.routes.library.get_supabase", return_value=mock_db), \
             patch("app.api.routes.library.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.api.routes.library.graph_service.log_event", new_callable=AsyncMock), \
             patch("app.services.vault_events_service.log_vault_event", new_callable=AsyncMock) as mock_log:
            mock_run.side_effect = [SimpleNamespace(data=[{"id": "i1"}])]
            result = _run(save_item(body, user_id="user1"))

        assert result["id"] == "i1"
        kwargs = mock_log.call_args.kwargs
        assert kwargs["event_type"] == "vault_item_saved"
        assert kwargs["entity_type"] == "library_item"
        assert kwargs["entity_id"] == "i1"
        assert kwargs["ticker"] == "NVDA"
        assert kwargs["title"] == "Mi tesis sobre NVDA"
        # Must match reconcile_library_items' own dedup_key exactly.
        assert kwargs["dedup_key"] == "library_items:i1"
        assert kwargs["metadata"] == {"item_type": "note"}
        # The item's body must never leak into the Timeline row.
        assert "contenido muy largo y privado" not in str(kwargs)

    def test_a_logging_failure_never_breaks_saving_an_item(self):
        from app.api.routes.library import save_item, LibraryItemCreate

        mock_db = MagicMock()
        body = LibraryItemCreate(item_type="note", title="x")

        class _BoomDB:
            def table(self, _name):
                raise RuntimeError("vault_events table unreachable")

        with patch("app.api.routes.library.get_supabase", return_value=mock_db), \
             patch("app.api.routes.library.run_query", new_callable=AsyncMock) as mock_run, \
             patch("app.api.routes.library.graph_service.log_event", new_callable=AsyncMock), \
             patch("app.services.vault_events_service.get_supabase", return_value=_BoomDB()):
            mock_run.side_effect = [SimpleNamespace(data=[{"id": "i2"}])]
            result = _run(save_item(body, user_id="user1"))

        assert result["id"] == "i2"
