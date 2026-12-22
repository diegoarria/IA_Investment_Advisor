-- Migration 136: library_items favorites, archiving, and real full-text search
-- Nuvos Vault redesign, Fase A (Data Foundation).
--
-- Purely additive to library_items (migration 027) — no existing column,
-- index, policy, or row is touched or backfilled.
--
-- is_favorite / archived_at: support the Vault UI's favorite/archive
-- actions without any new table — these are per-item flags on the item's
-- own row, consistent with how the item already stores everything else
-- about itself. archived_at is a nullable timestamp (not a boolean) so an
-- "unarchive" has its original archive time available if ever needed, and
-- so list queries can order/filter by it directly.
--
-- search_vector: this project's first real Postgres full-text search
-- column anywhere (confirmed via repo-wide grep — no tsvector/GIN/pg_trgm
-- usage exists today). It replaces library.py's current full-table-scan,
-- in-Python substring search (`_item_matches_query`, up to 500 rows per
-- user pulled into the app just to filter in memory) with an indexed
-- query. GENERATED ALWAYS keeps it in sync automatically on every
-- insert/update — no application code has to remember to maintain it.
-- 'spanish' config matches the product's primary language; English
-- titles/notes still get partial matches since unaccent/stemming still
-- splits on word boundaries.

ALTER TABLE library_items
  ADD COLUMN IF NOT EXISTS is_favorite  BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS archived_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS search_vector tsvector
    GENERATED ALWAYS AS (
      to_tsvector('spanish', coalesce(title, '') || ' ' || coalesce(body, ''))
    ) STORED;

CREATE INDEX IF NOT EXISTS idx_library_items_search_vector
  ON library_items USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_library_user_favorite
  ON library_items (user_id, is_favorite) WHERE is_favorite = true;

CREATE INDEX IF NOT EXISTS idx_library_user_archived
  ON library_items (user_id, archived_at);

COMMENT ON COLUMN library_items.is_favorite IS
  'Vault redesign Fase A: user-toggled favorite, surfaced in the Vault Overview area.';
COMMENT ON COLUMN library_items.archived_at IS
  'Vault redesign Fase A: NULL = active/visible by default; set = archived (soft, user-reversible, item still fully readable/linkable).';
COMMENT ON COLUMN library_items.search_vector IS
  'Vault redesign Fase A: generated tsvector over title+body for GIN-indexed full-text search, replacing the previous in-memory Python substring filter in library.py.';

-- Rollback: `ALTER TABLE library_items DROP COLUMN is_favorite, DROP COLUMN archived_at, DROP COLUMN search_vector;`
-- (dropping search_vector also drops its GIN index automatically; the
-- other two indexes would need an explicit DROP INDEX first if rolling
-- back only those columns).
