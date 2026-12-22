-- Migration 135: vault_events — Nuvos Vault redesign, Fase A (Data Foundation)
--
-- A generic ACTIVITY INDEX, not a new source of truth. Every event here
-- points back at a row that already exists somewhere else (library_items,
-- vault_links, user_investment_theses, investment_decisions,
-- user_financial_goals, chat_history, investment_graph_events, ...) via
-- entity_type/entity_id — this table never copies the original content,
-- only enough to render a Timeline row without a join (title/description/
-- ticker/metadata).
--
-- Deliberately NOT an extension of investment_graph_events (migration
-- 042): that table is ticker-centric (its "entity" is always a ticker)
-- and already has 4 production consumers (Bitácora in Mi Perfil, Wrapped,
-- Monthly Report, compute_metrics) with a fixed semantics. Adding a
-- generic entity_type/entity_id to it would risk those consumers for no
-- benefit — vault_events can read investment_graph_events as one of its
-- sources instead, the same way it reads any other source table.
--
-- Ownership: as with vault_links and library_items, RLS below is defense
-- in depth / documentation only — the backend always connects via
-- service_role (app/core/database.py get_supabase()), which bypasses RLS
-- entirely. The real ownership guarantee is `.eq("user_id", user_id)` in
-- every query in app/services/vault_events_service.py, and — critically —
-- a second re-check against the ORIGINAL table whenever entity_id is used
-- to resolve real content (never trust that the entity_id stored here is
-- still owned by this row's user_id; the vault_links Fase 5.1B audit is
-- the reason this discipline exists: ownership checked at write time was
-- never enough on its own).
--
-- Idempotency: dedup_key is nullable (not every caller has a natural
-- dedup key yet — Fase A ships no production caller), but when present it
-- is unique per user, so a retried write is a no-op, never a duplicate
-- Timeline row.

CREATE TABLE IF NOT EXISTS vault_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type    TEXT NOT NULL,
  title         TEXT NOT NULL,
  description   TEXT,
  source_module TEXT NOT NULL,
  entity_type   TEXT,
  entity_id     UUID,
  ticker        TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at   TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dedup_key     TEXT
);

CREATE INDEX IF NOT EXISTS idx_vault_events_user_time   ON vault_events (user_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_vault_events_user_ticker ON vault_events (user_id, ticker) WHERE ticker IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vault_events_user_entity ON vault_events (user_id, entity_type, entity_id) WHERE entity_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_events_user_dedup ON vault_events (user_id, dedup_key) WHERE dedup_key IS NOT NULL;

ALTER TABLE vault_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vault_events_self ON vault_events;
CREATE POLICY vault_events_self ON vault_events
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

COMMENT ON TABLE vault_events IS
  'Nuvos Vault activity index (Vault redesign Fase A) — points at rows in other tables via entity_type/entity_id, never duplicates their content. Not wired into any production write path yet (Fase A ships the table + service + tests only; capture integration is a later phase). Ownership must be re-verified against the original table on every read that resolves entity_id, never trusted from this row alone.';

-- Rollback: `DROP TABLE IF EXISTS vault_events;` — no other table
-- references vault_events (it only points outward via entity_id, never
-- the reverse), so dropping it is always safe and has zero effect on any
-- other table or feature.
