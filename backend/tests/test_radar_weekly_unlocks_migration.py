"""
Migration 139 (radar_weekly_unlocks) — Fase 1 of the Nuvos Radar Freemium
gate, not yet applied to any real database (same posture as every other
migration test in this repo — static assertions against the .sql text,
no live Postgres, no Docker). Verifies:

1. The table enforces "re-opening an unlocked ticker never consumes a
   second slot" via a UNIQUE(user_id, ticker, week_start) constraint.
2. RLS is enabled and FORCED, with only a SELECT policy for
   anon/authenticated — no INSERT/UPDATE/DELETE policy exists, and the
   table privilege itself is explicitly revoked, so a user cannot
   manipulate their own unlock rows directly.
3. radar_unlock_ticker() takes an advisory lock BEFORE reading the
   count or inserting (the actual concurrency guarantee), is idempotent
   for an already-unlocked ticker, never lets the count exceed the
   limit, and exempts AAPL/AMZN/MSFT before taking the lock at all.
4. EXECUTE on the RPC is revoked from PUBLIC/anon/authenticated (same
   discipline as migration 124), since the function trusts p_user_id
   as input with no auth check of its own.
5. week_start is a parameter, not computed inside SQL — the timezone
   math (America/New_York, Monday-Sunday) stays owned by the backend.
"""
import re
from pathlib import Path

MIGRATION_PATH = Path(__file__).resolve().parent.parent / "migrations" / "139_radar_weekly_unlocks.sql"


def _sql() -> str:
    return MIGRATION_PATH.read_text()


def _executable(sql: str) -> str:
    return "\n".join(l for l in sql.splitlines() if not l.strip().startswith("--"))


def test_table_has_unique_constraint_on_user_ticker_week():
    sql = _executable(_sql())
    assert re.search(r"UNIQUE\s*\(\s*user_id\s*,\s*ticker\s*,\s*week_start\s*\)", sql)


def test_table_has_supporting_index_for_weekly_count_query():
    sql = _executable(_sql())
    assert re.search(
        r"CREATE INDEX.*idx_radar_weekly_unlocks_user_week\s+ON\s+radar_weekly_unlocks\(user_id,\s*week_start\)",
        sql,
    )


def test_user_id_references_auth_users_with_cascade_delete():
    sql = _executable(_sql())
    assert "REFERENCES auth.users(id) ON DELETE CASCADE" in sql


def test_rls_enabled_and_forced():
    sql = _executable(_sql())
    assert "ALTER TABLE radar_weekly_unlocks ENABLE ROW LEVEL SECURITY;" in sql
    assert "ALTER TABLE radar_weekly_unlocks FORCE ROW LEVEL SECURITY;" in sql


def test_only_a_select_policy_exists_no_write_policy():
    sql = _executable(_sql())
    policies = re.findall(r'CREATE POLICY\s+"[^"]+"\s+ON\s+radar_weekly_unlocks\s+(FOR\s+\w+)', sql)
    assert policies == ["FOR SELECT"], (
        f"expected exactly one SELECT-only policy on radar_weekly_unlocks, found {policies!r} — "
        "a FOR ALL/INSERT/UPDATE/DELETE policy here would let a user write their own rows directly"
    )
    assert 'USING (auth.uid() = user_id)' in sql


def test_table_privileges_revoked_for_direct_writes():
    sql = _executable(_sql())
    assert re.search(
        r"REVOKE\s+INSERT,\s*UPDATE,\s*DELETE\s+ON\s+radar_weekly_unlocks\s+FROM\s+anon,\s*authenticated",
        sql,
    )


def test_function_signature_and_return_shape():
    sql = _sql()
    assert re.search(
        r"CREATE OR REPLACE FUNCTION radar_unlock_ticker\s*\(\s*"
        r"p_user_id\s+UUID,\s*p_ticker\s+TEXT,\s*p_week_start\s+DATE,\s*p_limit\s+INT\s+DEFAULT\s+3\s*\)",
        sql,
    )
    assert "RETURNS TABLE(allowed BOOLEAN, unlocked_count INT, already_unlocked BOOLEAN)" in sql


def test_exemptions_checked_before_the_advisory_lock():
    sql = _sql()
    func_body = sql.split("CREATE OR REPLACE FUNCTION radar_unlock_ticker")[1]
    exempt_idx = func_body.find("ANY (ARRAY['AAPL', 'AMZN', 'MSFT'])")
    lock_idx = func_body.find("pg_advisory_xact_lock(hashtext(p_user_id::text))")
    assert exempt_idx != -1, "exempt-ticker short-circuit missing from the function body"
    assert lock_idx != -1, "advisory lock missing from the function body"
    assert exempt_idx < lock_idx, (
        "AAPL/AMZN/MSFT must never contend for the per-user advisory lock — "
        "the exemption check must come first"
    )


def test_advisory_lock_taken_before_any_count_or_insert():
    sql = _sql()
    func_body = sql.split("CREATE OR REPLACE FUNCTION radar_unlock_ticker")[1]
    lock_idx = func_body.find("pg_advisory_xact_lock")
    count_idx = func_body.find("SELECT COUNT(*)")
    insert_idx = func_body.find("INSERT INTO radar_weekly_unlocks")
    assert lock_idx != -1 and count_idx != -1 and insert_idx != -1
    assert lock_idx < count_idx < insert_idx, (
        "the function must take the per-user lock BEFORE reading the weekly count or "
        "inserting — otherwise two concurrent requests for two different new tickers "
        "can both observe count < limit and both insert, exceeding the 3-ticker cap"
    )


def test_insert_is_idempotent_via_on_conflict_do_nothing():
    sql = _sql()
    assert "ON CONFLICT (user_id, ticker, week_start) DO NOTHING" in sql


def test_already_unlocked_ticker_returns_allowed_without_reinserting():
    sql = _sql()
    func_body = sql.split("CREATE OR REPLACE FUNCTION radar_unlock_ticker")[1]
    exists_check = re.search(r"IF v_exists THEN\s+RETURN QUERY SELECT TRUE,\s*v_count,\s*TRUE;", func_body)
    assert exists_check, "re-opening an already-unlocked ticker must return allowed=TRUE without touching the limit"
    # that branch must come before the INSERT statement, i.e. it returns early
    assert func_body.find("IF v_exists THEN") < func_body.find("INSERT INTO radar_weekly_unlocks")


def test_limit_enforced_before_insert():
    sql = _sql()
    func_body = sql.split("CREATE OR REPLACE FUNCTION radar_unlock_ticker")[1]
    limit_check = re.search(r"IF v_count >= p_limit THEN\s+RETURN QUERY SELECT FALSE,", func_body)
    assert limit_check, "exceeding p_limit must return allowed=FALSE"
    assert func_body.find("IF v_count >= p_limit THEN") < func_body.find("INSERT INTO radar_weekly_unlocks")


def test_week_start_is_a_parameter_not_computed_in_sql():
    sql = _sql()
    # The function must never derive "today's week" itself (CURRENT_DATE,
    # date_trunc('week', ...), NOW()::date) — that timezone math belongs
    # to the Python layer (America/New_York Monday-Sunday boundary), not
    # to Postgres's session timezone, which could differ from server to
    # server.
    func_body = sql.split("CREATE OR REPLACE FUNCTION radar_unlock_ticker")[1]
    body_only = func_body.split("$$ LANGUAGE plpgsql")[0]
    assert "p_week_start" in body_only
    for forbidden in ("CURRENT_DATE", "date_trunc", "NOW()::date", "now()::date"):
        assert forbidden not in body_only, f"{forbidden} found — week boundary must be computed by the caller, not in SQL"


def test_execute_revoked_from_public_anon_authenticated():
    sql = _sql()
    assert re.search(
        r"REVOKE EXECUTE ON FUNCTION radar_unlock_ticker\(UUID, TEXT, DATE, INT\)\s+"
        r"FROM PUBLIC, anon, authenticated",
        sql,
    )


def test_function_is_security_invoker_with_locked_search_path():
    sql = _sql()
    assert "SECURITY INVOKER" in sql
    assert "SET search_path = public, pg_temp" in sql
    assert "SECURITY DEFINER" not in sql
