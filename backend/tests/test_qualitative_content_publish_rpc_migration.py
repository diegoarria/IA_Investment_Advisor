"""
Migration 129 (publish_company_qualitative_content: + 7 new parameters for
migration 128's summary fields) — not yet applied to any real database
(same posture as migration 128's own test). Verifies, without a live DB:

1. The migration defines a NEW 14-parameter overload of
   publish_company_qualitative_content (CREATE OR REPLACE, no DROP of the
   existing 5-param/7-param overloads from migrations 123/126) — every
   existing call signature keeps resolving to the function it always did.
2. None of the 7 new parameters carries a DEFAULT — same "no default on
   an added parameter list, to avoid an ambiguous-overload Postgres error"
   reasoning migration 126 already used for p_leadership/p_industry.
3. The REVOKE/search_path hardening (migration 124's discipline) is
   re-stated for this new overload's exact signature.
4. The function body actually inserts all 7 new columns, not just accepts
   them as unused parameters.
"""
import re
from pathlib import Path

MIGRATION_PATH = Path(__file__).resolve().parent.parent / "migrations" / "129_qualitative_content_publish_rpc_summary_fields.sql"

NEW_PARAMS = [
    "p_business_model_summary_en", "p_sells_summary", "p_sells_summary_en",
    "p_customers_summary", "p_customers_summary_en", "p_moat_summary", "p_moat_summary_en",
]
NEW_COLUMNS = [
    "business_model_summary_en", "sells_summary", "sells_summary_en",
    "customers_summary", "customers_summary_en", "moat_summary", "moat_summary_en",
]


def _sql() -> str:
    return MIGRATION_PATH.read_text()


def test_migration_defines_create_or_replace_not_a_drop():
    sql = _sql()
    assert "CREATE OR REPLACE FUNCTION publish_company_qualitative_content" in sql
    # Only the rollback note (a SQL comment) mentions DROP FUNCTION — no
    # executable statement in this file drops anything. The existing
    # 5-param/7-param overloads from migrations 123/126 are never touched.
    executable_lines = [l for l in sql.splitlines() if not l.strip().startswith("--")]
    assert "DROP FUNCTION" not in "\n".join(executable_lines)


def test_migration_adds_all_7_new_parameters_with_no_default():
    sql = _sql()
    func_match = re.search(
        r"CREATE OR REPLACE FUNCTION publish_company_qualitative_content\s*\((.*?)\)\s*RETURNS",
        sql, re.DOTALL,
    )
    assert func_match, "could not locate the function's parameter list"
    param_list = func_match.group(1)

    for param in NEW_PARAMS:
        assert re.search(rf"\b{param}\s+TEXT", param_list), f"{param} missing or not TEXT"
    assert "DEFAULT" not in param_list, (
        "a DEFAULT on a new parameter would make this 14-arg function callable "
        "with fewer arguments, colliding with the existing 7-param overload"
    )


def test_migration_preserves_every_original_parameter():
    sql = _sql()
    for original_param in ["p_ticker", "p_business_model_summary", "p_moat", "p_risks",
                           "p_updated_by", "p_leadership", "p_industry"]:
        assert original_param in sql


def test_function_body_inserts_all_7_new_columns():
    sql = _sql()
    insert_match = re.search(r"INSERT INTO company_qualitative_content\s*\((.*?)\)\s*VALUES", sql, re.DOTALL)
    assert insert_match, "could not locate the INSERT column list"
    insert_columns = insert_match.group(1)
    for column in NEW_COLUMNS:
        assert column in insert_columns, f"{column} not inserted by the function body"


def test_migration_restates_execute_hardening_for_the_new_signature():
    sql = _sql()
    assert "REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content" in sql
    assert "FROM PUBLIC, anon, authenticated" in sql
    assert "SET search_path = public, pg_temp" in sql
    # The REVOKE/ALTER must target the NEW 14-arg signature specifically
    # (not just repeat the old one), same discipline migration 126 used.
    revoke_match = re.search(r"REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content\s*\((.*?)\)", sql, re.DOTALL)
    assert revoke_match
    revoke_sig = revoke_match.group(1)
    # 14 total params: 7 original types + 7 new TEXT params.
    assert revoke_sig.count(",") == 13
