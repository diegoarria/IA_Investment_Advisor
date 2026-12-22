-- Migration 137: vault_reconciliation_state — Nuvos Vault redesign, Fase B
-- (Event Intelligence).
--
-- Internal job bookkeeping, not user data: one row per reconciliation
-- "stream" (a forward watermark scan, or a deletion-prune sweep, over one
-- source table), tracking exactly where that stream left off so a
-- restart resumes instead of rescanning everything or skipping rows.
--
-- Deliberately keyed by (occurred_at, id) rather than a single
-- timestamp: a plain "WHERE occurred_at > last_watermark" misses rows
-- that share the exact same occurred_at as the watermark row (real with
-- batched/backfilled writes), and reprocessing by "WHERE occurred_at >=
-- last_watermark" would re-emit the watermark row itself forever. The
-- (occurred_at, id) pair gives a strict total order to page through
-- safely either way.
--
-- No RLS: this table holds no user content, only job cursors
-- (source_key, a timestamp, a UUID). It is never filtered by user_id and
-- never read by any user-facing endpoint — only by
-- vault_reconciliation_service.py, which always runs under service_role
-- regardless. RLS would add a policy with no real access pattern to
-- protect.

CREATE TABLE IF NOT EXISTS vault_reconciliation_state (
  source_key       TEXT PRIMARY KEY,
  last_occurred_at TIMESTAMPTZ,
  last_id          UUID,
  rows_processed   BIGINT NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE vault_reconciliation_state IS
  'Nuvos Vault, Fase B — per-source watermark/cursor for vault_reconciliation_service.py. One row per reconciliation stream (e.g. "investment_decisions", "library_items:prune"). Not user data, no RLS by design.';

-- Rollback: `DROP TABLE IF EXISTS vault_reconciliation_state;` — safe at
-- any time; the worst case is the next reconciliation run rescans every
-- source table from the beginning (idempotent via vault_events'
-- dedup_key, just slower), never data loss or duplication.
