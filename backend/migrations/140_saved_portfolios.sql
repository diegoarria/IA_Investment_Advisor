-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 140: saved_portfolios — persistence for Nuvos Plus hypothetical
-- portfolios (Diego, 2027-01-01, Fase 1 of the Portfolio Builder /
-- Hypothetical Portfolios initiative — see docs/
-- NUVOS_PLUS_PORTFOLIO_BUILDER_ARCHITECTURE_PROPOSAL.md for the full product
-- rationale; this migration implements section F of that document).
--
-- Scope of this table: ONLY hypothetical/what-if allocations a user builds
-- and names in Strategy Lab. The user's real portfolio continues to live
-- exclusively in `user_portfolio` — this table never holds real positions,
-- and nothing here ever writes to `user_portfolio`. The distinction between
-- "real" and "hypothetical" is which table a row lives in, not a flag on a
-- shared table, so a bug in a boolean column can never blur the two.
--
-- Security design (RLS) — this deliberately does NOT just copy-paste an old
-- decision. A focused review (2027-01-01) found:
--   - `user_portfolio`/`user_paper_trading` are NOT an example of "no RLS" —
--     migration 019 already hardened them after a real 2026 incident where
--     RLS was half-enabled with zero policies and silently broke every
--     portfolio/paper-trading write in production. That migration's
--     resulting pattern (owner policy + explicit service_role bypass
--     policy) is the current, validated convention for this table family,
--     not the original mistake.
--   - The backend's own Supabase client always connects with the
--     service-role key (`backend/app/core/database.py`), so RLS adds no
--     protection against a bug in this repo's own `.eq("user_id", ...)`
--     filtering — that class of bug is still a real bug regardless of RLS.
--   - RLS DOES protect against something real and not hypothetical: the
--     Supabase anon key ships inside every web/mobile bundle, and anyone
--     holding it plus ANY valid user JWT (e.g. their own session token) can
--     call Supabase's PostgREST endpoint directly over HTTP, bypassing this
--     backend's authorization code entirely. Without RLS, that direct call
--     could read or write another user's saved portfolios.
-- Conclusion: enable RLS, following the exact `user_portfolio` (migration
-- 019) pattern — owner policy + explicit service_role bypass policy — as
-- defense-in-depth alongside (not instead of) the backend's own
-- `user_id`-scoped queries.
--
-- The per-user row cap (10 saved portfolios) is enforced in the API layer
-- (saved_portfolios.py), not here — a DB-level CHECK constraint cannot
-- express "count of existing rows for this user_id", and a trigger for a
-- soft, product-tunable limit like this is unnecessary complexity.
--
-- NOT YET APPLIED to Supabase — prepared for review, same discipline as
-- every other migration in this repo. Do not run against production until
-- explicitly approved.
--
-- Rollback:
--   DROP POLICY IF EXISTS "Users own saved portfolios" ON saved_portfolios;
--   DROP POLICY IF EXISTS "Service: saved portfolios" ON saved_portfolios;
--   DROP TABLE IF EXISTS saved_portfolios;
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS saved_portfolios (
  user_id              text        NOT NULL,
  portfolio_key        text        NOT NULL DEFAULT gen_random_uuid()::text,
  name                 text        NOT NULL,
  allocations          jsonb       NOT NULL, -- [{ "ticker": "NVDA", "weight_pct": 35 }, ...]
  initial_capital      numeric,
  monthly_contribution numeric,
  period               text,       -- "1y" | "3y" | "5y" | "10y"
  rebalance_frequency  text,       -- "none" | "monthly" | "quarterly" | "annual"
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, portfolio_key)
);

CREATE INDEX IF NOT EXISTS idx_saved_portfolios_user_id ON saved_portfolios (user_id);

-- user_id is `text` (not `uuid`), matching user_portfolio/user_paper_trading,
-- so auth.uid() needs the same explicit cast used in migration 019.
ALTER TABLE saved_portfolios ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users own saved portfolios" ON saved_portfolios;
DROP POLICY IF EXISTS "Service: saved portfolios"  ON saved_portfolios;
CREATE POLICY "Users own saved portfolios" ON saved_portfolios FOR ALL USING (auth.uid()::text = user_id);
CREATE POLICY "Service: saved portfolios"  ON saved_portfolios FOR ALL TO service_role USING (true);
