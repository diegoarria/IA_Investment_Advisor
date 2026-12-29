-- Migration 139: radar_weekly_unlocks — persistence for the Nuvos Radar
-- Freemium access gate (Diego, 2026-12-29 Fase 1 authorization).
--
-- Business rules this table + RPC exist to enforce (confirmed by Diego,
-- do not change without his explicit sign-off — see the Fase 1 audit
-- that preceded this migration):
--   - Free users: 3 DISTINCT tickers unlocked per calendar week.
--   - AAPL, AMZN, MSFT are permanently exempt — never consume a slot,
--     never need a row in this table.
--   - Re-opening a ticker already unlocked this week never consumes a
--     second slot (UNIQUE constraint + idempotent RPC).
--   - Week = Monday 00:00 to Sunday 23:59, America/New_York. This
--     migration does NOT compute that boundary — `week_start` is passed
--     in by the backend (Python owns the timezone math, already the
--     project's convention for every other ET-anchored decision), the
--     SQL layer only ever compares the date it's given.
--   - Premium users and the 3 exempt tickers never call this RPC at
--     all (checked in the application layer, `radar_access_service.py`,
--     Fase 2) — this table only ever holds rows for a Free user's
--     non-exempt unlocks.
--
-- This REVOKES the 2026-11-29 "Radar is open to everyone, no tier gate"
-- decision — Diego's explicit 2026-12-29 instruction. RadarPremiumGate.tsx
-- itself is NOT touched by this migration (that's Fase 2, separately
-- authorized); this migration only lays down the persistence + the
-- atomic counting primitive.
--
-- NOT YET APPLIED to Supabase — prepared for review, same discipline as
-- every other migration in this repo (123, 126, 127...). Do not run
-- against production until explicitly approved.
--
-- Rollback: DROP FUNCTION radar_unlock_ticker(UUID, TEXT, DATE, INT);
-- DROP TABLE radar_weekly_unlocks;

CREATE TABLE IF NOT EXISTS radar_weekly_unlocks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ticker      TEXT NOT NULL,
  week_start  DATE NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- The single mechanism that makes "re-opening a ticker never consumes
  -- a second slot" true at the data layer, not just in application
  -- logic: a second unlock attempt for the same (user, ticker, week)
  -- hits this constraint (the RPC below turns that into a no-op/ON
  -- CONFLICT DO NOTHING, never an error the caller has to handle).
  UNIQUE (user_id, ticker, week_start)
);

-- Supports both queries the RPC runs every call — "does this exact row
-- already exist" (served by the UNIQUE index above) and "how many
-- distinct tickers does this user have unlocked this week" (this index;
-- the UNIQUE index alone is a poor fit for that second query since
-- week_start is not its leading column pair).
CREATE INDEX IF NOT EXISTS idx_radar_weekly_unlocks_user_week
  ON radar_weekly_unlocks(user_id, week_start);

ALTER TABLE radar_weekly_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE radar_weekly_unlocks FORCE ROW LEVEL SECURITY;

-- Deliberately asymmetric from user_radar_theses/user_portfolio's usual
-- "FOR ALL USING (auth.uid() = user_id)" pattern. This table backs a
-- security-relevant counter, not user-owned content — Diego's explicit
-- Fase 1 instruction is "impedir que los usuarios manipulen directamente
-- sus registros". A user may read their own unlock history (harmless,
-- and lets the frontend show "quedan 2 de 3" without a round trip
-- through the RPC), but INSERT/UPDATE/DELETE have NO policy for
-- anon/authenticated at all — only this table's owner (service_role,
-- which bypasses RLS) and the SECURITY INVOKER RPC below, called by the
-- backend using service_role, can ever write a row. A user with only
-- the anon/authenticated key cannot fabricate an unlock, delete one to
-- "free up" a slot, or edit unlocked_at/week_start to escape the limit.
CREATE POLICY "Users can read own radar unlocks" ON radar_weekly_unlocks
  FOR SELECT USING (auth.uid() = user_id);

-- Explicit defense-in-depth belt-and-suspenders, same discipline as
-- migration 124's REVOKE EXECUTE: PostgREST/Supabase already has no
-- INSERT/UPDATE/DELETE policy to satisfy for anon/authenticated (RLS
-- defaults to deny), but revoking the underlying table privilege too
-- means a future RLS policy change or a FORCE ROW LEVEL SECURITY toggle
-- elsewhere can't silently reopen direct writes to this specific table.
REVOKE INSERT, UPDATE, DELETE ON radar_weekly_unlocks FROM anon, authenticated;

-- Atomic "unlock this ticker for this user this week, or tell me the
-- limit is already spent" — the one operation Fase 2's two protected
-- endpoints (company-diagnostic, qualitative-content) will call before
-- deciding whether to build and return real data or a locked teaser.
--
-- Concurrency: two simultaneous requests for two DIFFERENT new tickers
-- from the same user (two tabs, two devices) must never both observe
-- "count = 2, under the limit" and both insert, landing at 4 unlocked
-- tickers. pg_advisory_xact_lock(hashtext(p_user_id::text)) serializes
-- every call for the same user within this transaction — the lock is
-- released automatically at COMMIT/ROLLBACK, so a crashed connection
-- can never leave it held. Two different users never contend with each
-- other (different hash, near-certainly different lock key); the rare
-- theoretical hash collision between two different users only costs
-- those two extra serialization on this one lightweight function, never
-- a correctness problem.
--
-- Idempotency: re-unlocking an already-unlocked ticker takes the SAME
-- lock (so it's still serialized relative to concurrent new unlocks for
-- that user) but always returns allowed=true without consuming a slot —
-- this is what makes "already unlocked this week" free, not a special
-- case the Python caller has to detect separately.
--
-- Exemptions: AAPL/AMZN/MSFT are checked here too, not only in the
-- Python service layer that's expected to skip calling this function
-- for them — a second, independent guard against a future caller
-- forgetting that check before invoking the RPC directly.
CREATE OR REPLACE FUNCTION radar_unlock_ticker(
  p_user_id    UUID,
  p_ticker     TEXT,
  p_week_start DATE,
  p_limit      INT DEFAULT 3
) RETURNS TABLE(allowed BOOLEAN, unlocked_count INT, already_unlocked BOOLEAN) AS $$
DECLARE
  v_count  INT;
  v_exists BOOLEAN;
BEGIN
  IF p_ticker = ANY (ARRAY['AAPL', 'AMZN', 'MSFT']) THEN
    RETURN QUERY SELECT TRUE, 0, TRUE;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

  SELECT EXISTS (
    SELECT 1 FROM radar_weekly_unlocks
    WHERE user_id = p_user_id AND ticker = p_ticker AND week_start = p_week_start
  ) INTO v_exists;

  SELECT COUNT(*)::INT INTO v_count FROM radar_weekly_unlocks
    WHERE user_id = p_user_id AND week_start = p_week_start;

  IF v_exists THEN
    RETURN QUERY SELECT TRUE, v_count, TRUE;
    RETURN;
  END IF;

  IF v_count >= p_limit THEN
    RETURN QUERY SELECT FALSE, v_count, FALSE;
    RETURN;
  END IF;

  INSERT INTO radar_weekly_unlocks (user_id, ticker, week_start)
  VALUES (p_user_id, p_ticker, p_week_start)
  ON CONFLICT (user_id, ticker, week_start) DO NOTHING;

  SELECT COUNT(*)::INT INTO v_count FROM radar_weekly_unlocks
    WHERE user_id = p_user_id AND week_start = p_week_start;

  RETURN QUERY SELECT TRUE, v_count, FALSE;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp;

-- Same posture as migration 124: deny PUBLIC/anon/authenticated the
-- ability to call this function directly (it has no auth check of its
-- own — p_user_id is trusted input, correct ONLY because the backend
-- derives it from the verified JWT via get_current_user_id and calls
-- this RPC with service_role, never forwarding a client-supplied
-- user_id). Without this REVOKE, an authenticated user could call
-- radar_unlock_ticker(<someone else's uuid>, ...) directly via
-- PostgREST and manipulate another user's weekly count.
REVOKE EXECUTE ON FUNCTION radar_unlock_ticker(UUID, TEXT, DATE, INT) FROM PUBLIC, anon, authenticated;
