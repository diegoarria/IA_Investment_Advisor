"""
Fase 4C (Arthur Contextual Intelligence) — unit tests for the contextual-
retrieval rollout flag added to app.core.feature_flags: a reused
system_settings + cache pattern (NOT a new parallel flag system), but
with the opposite fail-safe direction of is_ai_enabled()/require_ai_enabled
(fails CLOSED on any read error, never silently widens the rollout), plus
allowlist-only semantics (enabled=True with an empty allowlist still means
"on for nobody").
"""
import app.core.feature_flags as feature_flags


class _FakeQuery:
    def __init__(self, rows):
        self._rows = rows

    def select(self, *_a, **_k):
        return self

    def eq(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    async def execute(self):
        return type("R", (), {"data": self._rows})()


class _FakeDB:
    def __init__(self, rows):
        self._rows = rows

    def table(self, _name):
        return _FakeQuery(self._rows)


def _install_fake_db(monkeypatch, rows):
    monkeypatch.setattr(feature_flags, "get_supabase", lambda: _FakeDB(rows))
    async def fake_run_query(q):
        return await q.execute()
    monkeypatch.setattr(feature_flags, "run_query", fake_run_query)


def _no_cache(monkeypatch):
    # Force every call past the cache so each test exercises a real
    # (fake) DB read, never a previous test's cached value.
    monkeypatch.setattr(feature_flags, "cache_get", lambda key: None)
    captured = {}
    monkeypatch.setattr(feature_flags, "cache_set", lambda key, value, ttl: captured.update({key: value}))
    return captured


async def test_disabled_row_denies_everyone(monkeypatch):
    _no_cache(monkeypatch)
    _install_fake_db(monkeypatch, [{"value": {"enabled": False, "allowlist": ["user-1"]}}])
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is False


async def test_enabled_with_empty_allowlist_denies_everyone(monkeypatch):
    """enabled=True alone must never widen the rollout — an empty
    allowlist means on for nobody, by design."""
    _no_cache(monkeypatch)
    _install_fake_db(monkeypatch, [{"value": {"enabled": True, "allowlist": []}}])
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is False
    assert await feature_flags.is_contextual_retrieval_enabled_for("anyone-else") is False


async def test_enabled_with_user_on_allowlist_grants_only_that_user(monkeypatch):
    _no_cache(monkeypatch)
    _install_fake_db(monkeypatch, [{"value": {"enabled": True, "allowlist": ["user-1", "user-2"]}}])
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is True
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-2") is True
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-3") is False


async def test_no_row_at_all_denies_everyone(monkeypatch):
    _no_cache(monkeypatch)
    _install_fake_db(monkeypatch, [])
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is False


async def test_read_error_fails_closed(monkeypatch, caplog):
    """The opposite fail-safe direction of is_ai_enabled(): a transient
    system_settings read error must DENY, never silently enable, the
    personalization rollout."""
    import logging
    _no_cache(monkeypatch)

    def raising_get_supabase():
        raise RuntimeError("connection refused")
    monkeypatch.setattr(feature_flags, "get_supabase", raising_get_supabase)

    with caplog.at_level(logging.WARNING):
        result = await feature_flags.is_contextual_retrieval_enabled_for("user-1")
    assert result is False
    assert any("defaulting to DISABLED" in r.message for r in caplog.records)


async def test_malformed_value_shape_is_treated_as_disabled(monkeypatch):
    """A non-dict `value` (corrupted row, unexpected migration state)
    must degrade to disabled, not raise and not accidentally enable."""
    _no_cache(monkeypatch)
    _install_fake_db(monkeypatch, [{"value": "not-a-dict"}])
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is False


async def test_cached_value_is_reused_without_a_second_db_read(monkeypatch):
    calls = {"n": 0}

    class _CountingDB(_FakeDB):
        def table(self, _name):
            calls["n"] += 1
            return _FakeQuery(self._rows)

    cache_store = {}
    monkeypatch.setattr(feature_flags, "cache_get", lambda key: cache_store.get(key))
    monkeypatch.setattr(feature_flags, "cache_set", lambda key, value, ttl: cache_store.update({key: value}))
    monkeypatch.setattr(feature_flags, "get_supabase", lambda: _CountingDB([{"value": {"enabled": True, "allowlist": ["user-1"]}}]))
    async def fake_run_query(q):
        return await q.execute()
    monkeypatch.setattr(feature_flags, "run_query", fake_run_query)

    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is True
    assert await feature_flags.is_contextual_retrieval_enabled_for("user-1") is True
    assert calls["n"] == 1  # second call served from cache, no second DB read


async def test_get_contextual_retrieval_status_reports_the_real_row(monkeypatch):
    _install_fake_db(monkeypatch, [{
        "value": {"enabled": True, "allowlist": ["user-1"]},
        "reason": "pilot", "updated_at": "2026-12-10T00:00:00Z", "updated_by": "diego",
    }])
    status = await feature_flags.get_contextual_retrieval_status()
    assert status == {
        "enabled": True, "allowlist": ["user-1"],
        "reason": "pilot", "updated_at": "2026-12-10T00:00:00Z", "updated_by": "diego",
    }


async def test_get_contextual_retrieval_status_defaults_when_no_row(monkeypatch):
    _install_fake_db(monkeypatch, [])
    status = await feature_flags.get_contextual_retrieval_status()
    assert status == {"enabled": False, "allowlist": [], "reason": None, "updated_at": None, "updated_by": None}


async def test_get_contextual_retrieval_status_degrades_on_error(monkeypatch):
    def raising_get_supabase():
        raise RuntimeError("timeout")
    monkeypatch.setattr(feature_flags, "get_supabase", raising_get_supabase)
    status = await feature_flags.get_contextual_retrieval_status()
    assert status["enabled"] is False
    assert status["allowlist"] == []
    assert "error" in status


async def test_set_contextual_retrieval_flag_upserts_and_updates_cache_immediately(monkeypatch):
    upserted = {}

    class _FakeUpsertTable:
        def upsert(self, row):
            upserted.update(row)
            return self

        async def execute(self):
            return type("R", (), {"data": [upserted]})()

    class _FakeUpsertDB:
        def table(self, _name):
            return _FakeUpsertTable()

    monkeypatch.setattr(feature_flags, "get_supabase", lambda: _FakeUpsertDB())
    async def fake_run_query(q):
        return await q.execute()
    monkeypatch.setattr(feature_flags, "run_query", fake_run_query)

    cache_calls = []
    monkeypatch.setattr(feature_flags, "cache_set", lambda key, value, ttl: cache_calls.append((key, value)))

    events = []
    def fake_log_security_event(name, detail=""):
        events.append((name, detail))
    monkeypatch.setattr("app.core.security.log_security_event", fake_log_security_event)

    await feature_flags.set_contextual_retrieval_flag(
        enabled=True, allowlist=["user-1"], reason="pilot kickoff", actor="diego",
    )

    assert upserted["key"] == "contextual_retrieval"
    assert upserted["value"] == {"enabled": True, "allowlist": ["user-1"]}
    assert upserted["reason"] == "pilot kickoff"
    assert upserted["updated_by"] == "diego"
    # Cache updated immediately — a deliberate toggle must take effect
    # right away, not wait out the TTL.
    assert cache_calls and cache_calls[-1][1] == {"enabled": True, "allowlist": ["user-1"]}
    assert events and events[0][0] == "contextual_retrieval_toggled"


async def test_set_contextual_retrieval_flag_defaults_allowlist_to_empty_list(monkeypatch):
    upserted = {}

    class _FakeUpsertTable:
        def upsert(self, row):
            upserted.update(row)
            return self

        async def execute(self):
            return type("R", (), {"data": [upserted]})()

    class _FakeUpsertDB:
        def table(self, _name):
            return _FakeUpsertTable()

    monkeypatch.setattr(feature_flags, "get_supabase", lambda: _FakeUpsertDB())
    async def fake_run_query(q):
        return await q.execute()
    monkeypatch.setattr(feature_flags, "run_query", fake_run_query)
    monkeypatch.setattr(feature_flags, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr("app.core.security.log_security_event", lambda *a, **k: None)

    await feature_flags.set_contextual_retrieval_flag(enabled=False)
    assert upserted["value"] == {"enabled": False, "allowlist": []}
