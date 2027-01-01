-- Migration 141: single source of truth for "has this account actually
-- finished onboarding" — the new 8-step onboarding (2027-01) creates the
-- user_profiles row at step 02 (personal info), not at the end, so "a
-- profile row exists" no longer means "onboarding is complete" the way it
-- used to. Every place in the app that used to treat a 200 from GET
-- /profile as "onboarding done" must instead check this column.
--
-- Also the new anchor for when the 30-day Premium trial starts: Diego,
-- 2027-01 — "no quiero que los 30 días empiecen a consumirse mientras el
-- usuario todavía está completando el onboarding". trial_started_at moves
-- from being set at profile-creation time to being set only by the new,
-- idempotent POST /profile/complete-onboarding, called from the final
-- "Comenzar a explorar Nuvos" step.
--
-- Backfill: every account that exists today already finished the OLD
-- onboarding (profile creation WAS completion, under the old flow) and,
-- per create_profile's existing logic, already has trial_started_at set
-- (or is a manually-comped premium account that was never supposed to get
-- one). Backfilling onboarding_completed_at for all of them makes this
-- migration a true no-op for every existing user: their trial status,
-- access, and redirects are completely unaffected.
ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ NULL;

UPDATE user_profiles
  SET onboarding_completed_at = COALESCE(trial_started_at, created_at)
  WHERE onboarding_completed_at IS NULL;

-- Rollback: `ALTER TABLE user_profiles DROP COLUMN IF EXISTS onboarding_completed_at;`
-- (additive/nullable column, safe to drop — no other column or table
-- references it). Rolling back also requires reverting the accompanying
-- backend code change (profile.py) that stopped auto-setting
-- trial_started_at at profile-creation time, or new signups after a code
-- rollback would never get a trial started at all.
