-- Migration 129 (PREPARED ONLY — NOT applied anywhere, NOT authorized for
-- production in this pass; same posture as migration 128). Diego,
-- 2026-11-29/30, "Etapa A" of extending Nuvos Radar to the ~80-ticker
-- catalog: migration 128 added 7 nullable TEXT columns
-- (business_model_summary_en, sells_summary[_en], customers_summary[_en],
-- moat_summary[_en]) to company_qualitative_content, but
-- publish_company_qualitative_content() (last replaced in migration 126)
-- never learned to accept or persist them — publishing a draft that HAS
-- these 7 fields would silently publish a row with them NULL, exactly the
-- kind of silent-data-loss bug this table's whole design (migrations
-- 123-126) has been careful to avoid elsewhere.
--
-- WHY no DEFAULT on the 7 new parameters (same reasoning migration 126
-- used for p_leadership/p_industry): giving them a DEFAULT NULL would let
-- this 14-argument function also be called with only 7 arguments, which
-- Postgres could then no longer tell apart from the EXISTING 7-param
-- overload (migration 126's version) — "function ... is not unique".
-- Dropping the DEFAULT keeps every existing call signature (5-arg
-- original, 7-arg migration-126 version) resolving to exactly the
-- function it always did, untouched by this migration, while only a
-- genuine 14-argument call reaches this new overload.
-- qualitative_content_service.py::publish_version() already always passes
-- all 14 keys explicitly (even as None for a row from before these columns
-- existed), so the real app code path is unaffected either way.
--
-- Safety for the 10 already-published tickers: this migration does not
-- touch any existing row. It only adds a new function overload; the
-- 5-param and 7-param overloads from migrations 123/126 remain exactly as
-- they were, byte for byte, still callable by anything that still calls
-- them with those arities. No currently-published row is rewritten by
-- this migration — publishing again later (whenever that happens) is a
-- separate, explicit, later action.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS publish_company_qualitative_content(
--     TEXT, TEXT, JSONB, JSONB, TEXT, JSONB, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
-- (Safe — drops only this new 14-param overload; the 5-param and 7-param
-- overloads used by every row published before this migration are
-- untouched.)

CREATE OR REPLACE FUNCTION publish_company_qualitative_content(
  p_ticker TEXT,
  p_business_model_summary TEXT,
  p_moat JSONB,
  p_risks JSONB,
  p_updated_by TEXT,
  p_leadership JSONB,
  p_industry JSONB,
  p_business_model_summary_en TEXT,
  p_sells_summary TEXT,
  p_sells_summary_en TEXT,
  p_customers_summary TEXT,
  p_customers_summary_en TEXT,
  p_moat_summary TEXT,
  p_moat_summary_en TEXT
) RETURNS company_qualitative_content
LANGUAGE plpgsql
AS $$
DECLARE
  v_row company_qualitative_content;
  v_next_version INTEGER;
BEGIN
  SELECT COALESCE(MAX(version), 0) + 1 INTO v_next_version
    FROM company_qualitative_content WHERE ticker = p_ticker;

  UPDATE company_qualitative_content SET is_current = FALSE
    WHERE ticker = p_ticker AND is_current = TRUE;

  INSERT INTO company_qualitative_content (
    ticker, version, review_status, business_model_summary, moat, risks,
    leadership, industry, updated_by, published_at, published_by, is_current,
    business_model_summary_en, sells_summary, sells_summary_en,
    customers_summary, customers_summary_en, moat_summary, moat_summary_en
  ) VALUES (
    p_ticker, v_next_version, 'published', p_business_model_summary, p_moat, p_risks,
    p_leadership, p_industry, p_updated_by, now(), p_updated_by, TRUE,
    p_business_model_summary_en, p_sells_summary, p_sells_summary_en,
    p_customers_summary, p_customers_summary_en, p_moat_summary, p_moat_summary_en
  ) RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

-- Migration 124's hardening (REVOKE EXECUTE FROM PUBLIC/anon/authenticated,
-- locked search_path) — redo explicitly for this new 14-param overload,
-- same reasoning migration 126 used: CREATE OR REPLACE introducing a new
-- overload is a new grant-resolution target, not something the original
-- REVOKE/ALTER automatically covers.
REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content(
  TEXT, TEXT, JSONB, JSONB, TEXT, JSONB, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION publish_company_qualitative_content(
  TEXT, TEXT, JSONB, JSONB, TEXT, JSONB, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) SET search_path = public, pg_temp;
