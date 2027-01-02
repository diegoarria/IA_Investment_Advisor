"""
Migration 142 (company_qualitative_content: the 8 flat-prose summary
fields — business_model_summary from migration 123; business_model_
summary_en, sells_summary[_en], customers_summary[_en], moat_summary[_en]
from migration 128 — TEXT -> JSONB) — not yet applied to any real database
(same posture as migrations 128/129's own tests). Verifies, without a live
DB:

1. All 8 columns are re-typed TEXT -> JSONB via `to_jsonb(col)`, which is
   a lossless, additive-in-effect re-encoding (a plain string becomes a
   JSONB string scalar; NULL stays NULL) — no other column touched, no
   new table, no data rewrite.
2. A NEW 14-parameter overload of publish_company_qualitative_content is
   added with the 8 summary params as JSONB, and migration 129's
   TEXT-param 14-param overload is explicitly DROPped in the same
   migration — confirmed via the live project's
   `pg_get_function_identity_arguments` that migration 129's 14-param
   overload is the ONLY other 14-param candidate, so once the columns
   above are JSONB, leaving both defined would make
   qualitative_content_service.py's RPC call (always sending all 14 named
   keys) ambiguous to PostgREST/Postgres ("function is not unique" — a
   JSON string value is coercible to either TEXT or JSONB). The 5-param
   and 7-param overloads from migrations 123/126 are untouched — no
   caller sends a payload they could also match.
3. The REVOKE/search_path hardening is re-stated for the new signature.
4. The function body actually inserts all 8 summary columns.
"""
import re
from pathlib import Path

MIGRATION_PATH = Path(__file__).resolve().parent.parent / "migrations" / "142_qualitative_content_summary_sections_shape.sql"

SUMMARY_COLUMNS = [
    "business_model_summary", "business_model_summary_en",
    "sells_summary", "sells_summary_en",
    "customers_summary", "customers_summary_en",
    "moat_summary", "moat_summary_en",
]


def _sql() -> str:
    return MIGRATION_PATH.read_text()


def test_migration_retypes_all_8_summary_columns_to_jsonb_via_to_jsonb():
    sql = _sql()
    for column in SUMMARY_COLUMNS:
        pattern = rf"ALTER COLUMN\s+{column}\s+TYPE JSONB USING to_jsonb\({column}\)"
        assert re.search(pattern, sql), f"{column} not re-typed to JSONB via a lossless to_jsonb() cast"


def test_migration_does_not_touch_moat_risks_leadership_industry_columns():
    sql = _sql()
    alter_lines = "\n".join(l for l in sql.splitlines() if "ALTER COLUMN" in l)
    for untouched in ("moat ", "risks ", "leadership ", "industry "):
        assert untouched not in alter_lines, f"{untouched.strip()} should not be touched by this migration"


def test_migration_is_a_pure_column_retype_plus_one_function_overload_swap():
    sql = _sql()
    executable_lines = [l for l in sql.splitlines() if not l.strip().startswith("--")]
    executable = "\n".join(executable_lines)
    assert "CREATE TABLE" not in executable
    assert "DROP COLUMN" not in executable
    assert "CREATE POLICY" not in executable
    # Exactly one DROP FUNCTION — migration 129's 14-param TEXT overload,
    # made ambiguous (not just obsolete) by the column retype above. No
    # other DROP of any kind belongs in this migration.
    assert executable.count("DROP FUNCTION") == 1
    assert "DROP TABLE" not in executable
    drop_match = re.search(r"DROP FUNCTION IF EXISTS publish_company_qualitative_content\s*\((.*?)\);", executable, re.DOTALL)
    assert drop_match, "DROP FUNCTION must target publish_company_qualitative_content"
    dropped_params = drop_match.group(1)
    for column in SUMMARY_COLUMNS:
        assert re.search(rf"\bp_{column}\s+TEXT", dropped_params), (
            f"the dropped overload must be the TEXT-params one — p_{column} should be TEXT here"
        )


def test_migration_defines_create_or_replace_new_jsonb_overload():
    sql = _sql()
    func_match = re.search(
        r"CREATE OR REPLACE FUNCTION publish_company_qualitative_content\s*\((.*?)\)\s*RETURNS",
        sql, re.DOTALL,
    )
    assert func_match, "could not locate the function's parameter list"
    param_list = func_match.group(1)
    for column in SUMMARY_COLUMNS:
        param = f"p_{column}"
        assert re.search(rf"\b{param}\s+JSONB", param_list), f"{param} missing or not JSONB"
    assert "DEFAULT" not in param_list, (
        "a DEFAULT here would make this overload callable with fewer arguments, "
        "colliding with migration 129's 14-param TEXT overload (same arity)"
    )


def test_migration_preserves_every_original_non_summary_parameter():
    sql = _sql()
    for original_param in ["p_ticker", "p_moat", "p_risks", "p_updated_by", "p_leadership", "p_industry"]:
        assert original_param in sql


def test_function_body_inserts_all_8_summary_columns():
    sql = _sql()
    insert_match = re.search(r"INSERT INTO company_qualitative_content\s*\((.*?)\)\s*VALUES", sql, re.DOTALL)
    assert insert_match, "could not locate the INSERT column list"
    insert_columns = insert_match.group(1)
    for column in SUMMARY_COLUMNS:
        assert column in insert_columns, f"{column} not inserted by the function body"


def test_migration_restates_execute_hardening_for_the_new_signature():
    sql = _sql()
    assert "REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content" in sql
    assert "FROM PUBLIC, anon, authenticated" in sql
    assert "SET search_path = public, pg_temp" in sql
    revoke_match = re.search(r"REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content\s*\((.*?)\)", sql, re.DOTALL)
    assert revoke_match
    revoke_sig = revoke_match.group(1)
    # 14 total params, same arity as migration 129's TEXT overload.
    assert revoke_sig.count(",") == 13
    assert revoke_sig.count("JSONB") >= len(SUMMARY_COLUMNS)


def test_rollback_note_present_and_migration_marked_not_applied():
    sql = _sql()
    assert "PREPARED ONLY" in sql
    assert "NOT applied" in sql
    assert "Rollback:" in sql
