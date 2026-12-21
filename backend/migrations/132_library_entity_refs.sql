-- Migration 132: library_items.entity_refs — Nuvos Vault, Fase 1
--
-- Purely additive. Adds one nullable-with-default JSONB column to the
-- existing library_items table (migration 027) so a saved item can
-- reference more than one ticker (e.g. a future ETF/company comparison),
-- without touching the existing single `ticker` column that every current
-- row and every current reader (library.py, the mobile note screen)
-- already depends on.
--
-- Shape enforced at the application layer (app/api/routes/library.py):
--   entity_refs: [{"type": "ticker", "value": "AAPL"}, ...]
-- `type` is deliberately a single value today ("ticker" — Nuvos already
-- treats equities and ETFs as the same kind of ticker everywhere else in
-- the schema, e.g. investment_graph_events.ticker; no reason to invent a
-- distinction here). Left as TEXT so the set can widen later (the same
-- additive-CHECK pattern migration 116 used) without a destructive change.
--
-- No existing row changes shape: DEFAULT '[]' backfills every row that
-- predates this migration to an empty list, which is a no-op for readers
-- that don't yet know this column exists.
--
-- Rollback: `ALTER TABLE library_items DROP COLUMN entity_refs;` — safe,
-- since nothing written here is referenced by any other table yet.

ALTER TABLE library_items
  ADD COLUMN IF NOT EXISTS entity_refs JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMENT ON COLUMN library_items.entity_refs IS
  'Array of {"type":"ticker","value":"<TICKER>"} — additional entity associations beyond the primary `ticker` column. Validated in app/api/routes/library.py, not by a DB constraint (kept widenable without a migration).';
