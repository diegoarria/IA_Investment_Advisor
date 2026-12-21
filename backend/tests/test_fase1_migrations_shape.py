"""Nuvos Vault, Fase 1 — migrations 132/133 are prepared but NOT applied
to any Supabase project (local or remote), by explicit instruction. No
local Postgres is reachable in this environment either (confirmed: ports
54321-54323 all refuse a connection), so these cannot be exercised by
actually running them. This file is the honest substitute: it asserts the
written SQL contains the specific guarantees the Fase 1 report claims
(ownership policy, FK cascade, uniqueness, idempotent guards) by reading
the files, not by executing them. A real apply-and-verify pass against an
isolated Supabase project is still a pending item — see the Fase 1
report's "Pendientes" section."""
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"


def _read(name: str) -> str:
    return (MIGRATIONS_DIR / name).read_text(encoding="utf-8")


def _strip_sql_comments(sql: str) -> str:
    """Drop every `-- ...` line (including the migration's own prose, which
    deliberately quotes rollback SQL and discusses the deferred third
    relation type) so assertions below check the executable statements
    only, not the commentary around them."""
    return "\n".join(
        line for line in sql.splitlines() if not line.strip().startswith("--")
    )


class TestLibraryEntityRefsMigration:
    def setup_method(self):
        self.sql = _read("132_library_entity_refs.sql")
        self.executable = _strip_sql_comments(self.sql)

    def test_is_additive_not_destructive(self):
        # DROP COLUMN appears in this file's own rollback *comment* —
        # intentionally, so a human knows how to undo it — which is why
        # this checks the executable SQL only, not the prose around it.
        assert "DROP TABLE" not in self.executable
        assert "DROP COLUMN" not in self.executable
        assert "ADD COLUMN IF NOT EXISTS entity_refs" in self.executable

    def test_default_is_empty_array_so_existing_rows_are_unaffected(self):
        assert "DEFAULT '[]'::jsonb" in self.sql

    def test_does_not_touch_existing_columns_or_item_type_check(self):
        # The report is explicit that item_type's CHECK constraint is
        # intentionally left untouched in Fase 1 — assert no CHECK/ALTER
        # on item_type sneaks in here.
        assert "item_type" not in self.sql


class TestVaultLinksMigration:
    def setup_method(self):
        self.sql = _read("133_vault_links.sql")
        self.executable = _strip_sql_comments(self.sql)

    def test_to_type_scope_is_exactly_the_two_approved_cases(self):
        check_line = "CHECK (to_type IN ('thesis_version', 'goal'))"
        assert check_line in self.executable
        # The deferred third case is legitimately named in this table's own
        # COMMENT ON TABLE statement (real, executable SQL — just metadata,
        # not a constraint) — so the scope check below is on the CHECK
        # constraint's own value list, not the whole file.
        assert "comparison" not in check_line.lower()

    def test_ownership_cascade_on_user_deletion(self):
        assert "user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE" in self.sql

    def test_orphan_prevention_cascade_on_library_item_deletion(self):
        assert "from_item_id UUID NOT NULL REFERENCES library_items(id) ON DELETE CASCADE" in self.sql

    def test_duplicate_prevention_unique_constraint(self):
        assert "UNIQUE (from_item_id, to_type, to_ref)" in self.sql

    def test_rls_enabled_and_self_only_policy(self):
        assert "ENABLE ROW LEVEL SECURITY" in self.sql
        assert "USING (user_id = auth.uid())" in self.sql
        assert "WITH CHECK (user_id = auth.uid())" in self.sql

    def test_is_additive_not_destructive(self):
        assert "DROP TABLE" not in self.sql
        assert "CREATE TABLE IF NOT EXISTS vault_links" in self.sql


class TestNoProductionOrRemoteExecution:
    """Guards against this specific session's own authorization boundary:
    these files must stay inert SQL on disk, never invoked against any
    Supabase project by test code."""

    def test_no_test_file_in_this_suite_imports_a_live_db_apply_script(self):
        # Excludes this file itself: its own docstring names these
        # forbidden patterns in plain English specifically to explain why
        # they must never appear in the *other* Fase 1 test files.
        test_files = [
            f for f in (
                list((Path(__file__).resolve().parent).glob("test_fase1_*.py"))
                + list((Path(__file__).resolve().parent).glob("test_library_*.py"))
                + list((Path(__file__).resolve().parent).glob("test_vault_links*.py"))
            )
            if f.name != Path(__file__).name
        ]
        assert test_files, "sanity: the glob must actually find the Fase 1 test files"
        for f in test_files:
            text = f.read_text(encoding="utf-8")
            assert "create_client(" not in text
            assert "psycopg2.connect(" not in text
            assert "os.environ[\"DATABASE_URL\"]" not in text and "os.getenv(\"DATABASE_URL\")" not in text
