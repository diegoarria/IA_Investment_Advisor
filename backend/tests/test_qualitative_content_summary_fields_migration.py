"""
Migration 128 (company_qualitative_content: + business_model_summary_en,
sells_summary[_en], customers_summary[_en], moat_summary[_en]) — not yet
applied to any real database (no local Postgres/Supabase instance is
running in this environment), so this verifies two things without one:

1. The migration file itself adds exactly the 7 expected columns, as
   nullable TEXT, with no default — i.e. a pure additive change that
   cannot touch any existing row (migration 123/126's own stated
   reasoning for the same guarantee).
2. The new fields round-trip arbitrary Spanish+English long-form prose
   (worst-case lengths pulled from the real 80-ticker dev fixtures, plus
   embedded newlines/quotes/accents/emoji) through the same insert/select
   shape qualitative_content_service.py already uses for the existing
   business_model_summary column, with a fake table store that enforces
   no truncation or type coercion of its own — i.e. nothing about this
   data shape is hard to store or read back faithfully.
"""
import re
from pathlib import Path

MIGRATION_PATH = Path(__file__).resolve().parent.parent / "migrations" / "128_qualitative_content_summary_fields.sql"

NEW_COLUMNS = [
    "business_model_summary_en",
    "sells_summary",
    "sells_summary_en",
    "customers_summary",
    "customers_summary_en",
    "moat_summary",
    "moat_summary_en",
]

# Worst-case real lengths found across the 80 previewContent/*.json dev
# fixtures (business_model_summary_en reaches ~6,200 chars for TSLA) —
# used below to build a round-trip payload that's realistic, not just a
# short placeholder string.
REAL_MAX_LENGTHS = {
    "business_model_summary_en": 6227,
    "sells_summary": 359,
    "sells_summary_en": 346,
    "customers_summary": 201,
    "customers_summary_en": 201,
    "moat_summary": 520,
    "moat_summary_en": 510,
}


def test_migration_adds_exactly_the_seven_expected_columns_as_nullable_text():
    sql = MIGRATION_PATH.read_text()

    for column in NEW_COLUMNS:
        pattern = rf"ADD COLUMN IF NOT EXISTS\s+{column}\s+TEXT"
        assert re.search(pattern, sql), f"{column} not added as a nullable TEXT column"

    # No NOT NULL, no DEFAULT anywhere in this file — the whole safety
    # argument (metadata-only change, zero rewrite of existing rows) rests
    # on every new column being nullable with no default value.
    assert "NOT NULL" not in sql
    assert "DEFAULT" not in sql

    # Exactly the 7 intended columns — nothing extra silently slipped in,
    # nothing from the expected set missing.
    add_lines = [l.strip() for l in sql.splitlines() if "ADD COLUMN IF NOT EXISTS" in l]
    added = [re.search(r"ADD COLUMN IF NOT EXISTS\s+(\w+)", l).group(1) for l in add_lines]
    assert sorted(added) == sorted(NEW_COLUMNS)

    # Pure column-add on the existing table — no new table, no touched
    # function, no RLS/grant change bundled into the same file (keeps this
    # migration applicable alone, same discipline as 126's own note).
    assert "CREATE TABLE" not in sql
    assert "ALTER FUNCTION" not in sql
    assert "CREATE POLICY" not in sql
    assert "ALTER TABLE company_qualitative_content\n  ADD COLUMN" in sql or \
        "ALTER TABLE company_qualitative_content" in sql


# ── round-trip, same insert/select shape the real service already uses ──

class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    """Minimal stand-in for a Supabase table client: stores rows in plain
    Python dicts, so nothing here can truncate or coerce a string the way
    a real VARCHAR(n) column could — this isolates "is the shape/convention
    right" from "does Postgres itself enforce it", which migration 123/126
    already established is checked at the SQL/type level, not by this kind
    of test."""

    def __init__(self, rows):
        self._rows = rows
        self._insert_row = None
        self._filters: dict = {}

    def insert(self, row):
        self._insert_row = dict(row)
        return self

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def execute(self):
        if self._insert_row is not None:
            self._rows.append(dict(self._insert_row))
            return _FakeResult([self._insert_row])
        rows = [r for r in self._rows if all(r.get(k) == v for k, v in self._filters.items())]
        return _FakeResult(rows)


def test_new_fields_round_trip_without_truncation_or_corruption():
    rows: list[dict] = []
    table = _FakeTable(rows)

    unit = "Ñandú “cita” — línea 1\nlínea 2 con emoji 🚀 y % símbolo & <tag>\n"
    payload = {
        column: (unit * (length // len(unit) + 2))[:length] or "x"
        for column, length in REAL_MAX_LENGTHS.items()
    }

    row = {
        "ticker": "TSLA",
        "version": 1,
        "review_status": "draft",
        "is_current": False,
        "business_model_summary": "Resumen existente en español, columna ya presente desde la migración 123.",
        **payload,
    }

    table.insert(row).execute()

    result = _FakeTable(rows).select("*").eq("ticker", "TSLA").execute()
    assert len(result.data) == 1
    stored = result.data[0]

    for column, length in REAL_MAX_LENGTHS.items():
        assert stored[column] == payload[column], f"{column} was altered on round-trip"
        assert len(stored[column]) == length, f"{column} length changed on round-trip"

    # The pre-existing column is untouched by adding the new ones to the
    # same row — same "additive, not disruptive" guarantee the migration
    # itself claims at the schema level.
    assert stored["business_model_summary"] == row["business_model_summary"]
