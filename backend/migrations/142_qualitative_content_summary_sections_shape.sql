-- Migration 142 (PREPARED ONLY — NOT applied anywhere, NOT authorized for
-- production in this pass). Diego, 2027-01-01 — Nuvos Radar editorial
-- standard v1.0: the 8 flat-prose summary fields on
-- company_qualitative_content (business_model_summary from migration 123;
-- business_model_summary_en, sells_summary[_en], customers_summary[_en],
-- moat_summary[_en] from migration 128) were flagged as the concrete
-- readability problem this table has — AAPL's real published
-- business_model_summary is one 548-word paragraph with zero structure,
-- band-aided on the frontend by character-count slicing
-- (radarParagraphFormat.ts's splitIntoParagraphs) and a literal
-- magic-string search (ResumenPreview.tsx's splitBusinessSummary looking
-- for "Dos referencias de período") — never real subtitles.
--
-- This migration does NOT touch the already-well-structured `moat`,
-- `risks` (JSONB arrays), `leadership`, `industry` (JSONB objects) columns
-- — those already render well via the "Simplicidad Radical" expand/
-- collapse UI and are explicitly out of scope.
--
-- WHY ALTER COLUMN ... TYPE JSONB USING to_jsonb(col), not a new column:
-- `to_jsonb('some prose'::text)` produces a JSONB STRING SCALAR — so every
-- existing row's real prose survives this migration byte-for-byte, just
-- re-typed, with ZERO rewrite of its actual content. Postgrest/supabase-py
-- then decodes a JSONB string scalar back into a Python `str` (unchanged
-- behavior for every consumer that doesn't know about the new shape yet)
-- and a JSONB array back into a Python `list` — so the SAME column can
-- hold either the legacy flat-prose shape (a JSON string) or the new
-- section-array shape `[{"heading": str, "paragraphs": [str, ...],
-- "sources": [...]}]` (a JSON array), and every reader distinguishes them
-- with a plain `isinstance(value, str)` check — exactly what
-- qualitative_content_service.py's `_validate_summary_field` (see that
-- file) and both frontends' `parseQualitativeSections` (radarParagraphFormat.ts,
-- web + mobile) already do. No second column, no "shape version" flag
-- column, no migration-of-existing-rows step required at the DB level —
-- the type change alone is what makes the new shape representable.
--
-- Safety for the ~10 currently-published tickers and every draft beneath
-- them: `to_jsonb(text_column)` is a pure, lossless re-encoding for every
-- existing value — NULL stays NULL (`to_jsonb(NULL::text) IS NULL`), and
-- any non-null string round-trips back to the exact same string through
-- Postgrest's JSON decoding. This migration does not authorize, trigger,
-- or imply a content rewrite of any existing ticker — the ~354 unpublished
-- draft fixtures and ~10 published tickers stay exactly as they are until
-- a SEPARATE, later, explicitly-authorized step actually authors new
-- section-shaped content for them (Diego's staged plan, steps 2 and 4 —
-- neither is part of this migration).
--
-- Deliberately NOT part of this migration: no change to RLS (the existing
-- company_qualitative_content_read_published policy already covers the
-- whole row regardless of a column's type), no backfill, no change to
-- qualitative_content_service.py's Python-level validation (already
-- shape-aware — accepts either a plain string or a list of dicts for all
-- 8 fields, independent of what the underlying Postgres column type is).
--
-- Rollback: ALTER TABLE company_qualitative_content
--   ALTER COLUMN business_model_summary    TYPE TEXT USING (CASE WHEN jsonb_typeof(business_model_summary)    = 'string' THEN business_model_summary    #>> '{}' ELSE business_model_summary::text    END),
--   ALTER COLUMN business_model_summary_en TYPE TEXT USING (CASE WHEN jsonb_typeof(business_model_summary_en) = 'string' THEN business_model_summary_en #>> '{}' ELSE business_model_summary_en::text END),
--   ALTER COLUMN sells_summary             TYPE TEXT USING (CASE WHEN jsonb_typeof(sells_summary)             = 'string' THEN sells_summary             #>> '{}' ELSE sells_summary::text             END),
--   ALTER COLUMN sells_summary_en          TYPE TEXT USING (CASE WHEN jsonb_typeof(sells_summary_en)          = 'string' THEN sells_summary_en          #>> '{}' ELSE sells_summary_en::text          END),
--   ALTER COLUMN customers_summary         TYPE TEXT USING (CASE WHEN jsonb_typeof(customers_summary)         = 'string' THEN customers_summary         #>> '{}' ELSE customers_summary::text         END),
--   ALTER COLUMN customers_summary_en      TYPE TEXT USING (CASE WHEN jsonb_typeof(customers_summary_en)      = 'string' THEN customers_summary_en      #>> '{}' ELSE customers_summary_en::text      END),
--   ALTER COLUMN moat_summary              TYPE TEXT USING (CASE WHEN jsonb_typeof(moat_summary)              = 'string' THEN moat_summary              #>> '{}' ELSE moat_summary::text              END),
--   ALTER COLUMN moat_summary_en           TYPE TEXT USING (CASE WHEN jsonb_typeof(moat_summary_en)           = 'string' THEN moat_summary_en           #>> '{}' ELSE moat_summary_en::text           END);
-- (Safe for every row still in the legacy string shape — `#>> '{}'`
-- unwraps a JSONB string scalar back to plain TEXT unchanged. A row that
-- by then holds a real section ARRAY would instead fall back to a raw
-- JSON-text rendering of that array, which is why this rollback is only
-- safe before any real content is authored in the new shape — exactly
-- the state this migration leaves things in.)
--
-- DROP FUNCTION IF EXISTS publish_company_qualitative_content(
--   TEXT, JSONB, JSONB, JSONB, TEXT, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB);
-- then re-run migration 129's own `CREATE FUNCTION publish_company_
-- qualitative_content(...)` (the TEXT-params 14-arg version) verbatim to
-- restore it — this migration DROPs that original overload outright (see
-- below), it does not leave it in place, so a full rollback must recreate
-- it, not just remove the new one.

ALTER TABLE company_qualitative_content
  ALTER COLUMN business_model_summary    TYPE JSONB USING to_jsonb(business_model_summary),
  ALTER COLUMN business_model_summary_en TYPE JSONB USING to_jsonb(business_model_summary_en),
  ALTER COLUMN sells_summary             TYPE JSONB USING to_jsonb(sells_summary),
  ALTER COLUMN sells_summary_en          TYPE JSONB USING to_jsonb(sells_summary_en),
  ALTER COLUMN customers_summary         TYPE JSONB USING to_jsonb(customers_summary),
  ALTER COLUMN customers_summary_en      TYPE JSONB USING to_jsonb(customers_summary_en),
  ALTER COLUMN moat_summary              TYPE JSONB USING to_jsonb(moat_summary),
  ALTER COLUMN moat_summary_en           TYPE JSONB USING to_jsonb(moat_summary_en);

-- migration 129's 14-param overload of publish_company_qualitative_content
-- took these same 8 summary params as TEXT. Once the columns above are
-- JSONB, that overload would either break (no implicit TEXT->JSONB
-- assignment cast inside a PL/pgSQL INSERT) or — worse — coexist with the
-- new JSONB overload below at identical arity and identical parameter
-- names, which PostgREST's RPC-over-JSON call (qualitative_content_
-- service.py's publish_version, always sending all 14 named keys) cannot
-- disambiguate: a JSON string value is coercible to either TEXT or JSONB,
-- so Postgres would raise "function is not unique". Drop it explicitly —
-- confirmed via `pg_get_function_identity_arguments` against the live
-- project that this exact signature is migration 129's only 14-param
-- overload, so this DROP cannot collide with the 5-param or 7-param
-- overloads from migrations 123/126, which stay untouched (no caller
-- sends a 14-key payload that could also match their shorter signatures).
DROP FUNCTION IF EXISTS publish_company_qualitative_content(
  p_ticker TEXT, p_business_model_summary TEXT, p_moat JSONB, p_risks JSONB,
  p_updated_by TEXT, p_leadership JSONB, p_industry JSONB,
  p_business_model_summary_en TEXT, p_sells_summary TEXT, p_sells_summary_en TEXT,
  p_customers_summary TEXT, p_customers_summary_en TEXT,
  p_moat_summary TEXT, p_moat_summary_en TEXT
);

-- New 14-param overload of publish_company_qualitative_content with the 8
-- summary params as JSONB instead of TEXT (replaces migration 129's
-- TEXT-param version, dropped immediately above — every caller of the
-- 14-param form sends JSON-serializable values already, so the only
-- change a caller needs is that this is now the sole candidate overload).
-- Body is otherwise
-- byte-for-byte identical to migration 129's — same atomic flip-then-
-- insert, same crash safety.
CREATE OR REPLACE FUNCTION publish_company_qualitative_content(
  p_ticker TEXT,
  p_business_model_summary JSONB,
  p_moat JSONB,
  p_risks JSONB,
  p_updated_by TEXT,
  p_leadership JSONB,
  p_industry JSONB,
  p_business_model_summary_en JSONB,
  p_sells_summary JSONB,
  p_sells_summary_en JSONB,
  p_customers_summary JSONB,
  p_customers_summary_en JSONB,
  p_moat_summary JSONB,
  p_moat_summary_en JSONB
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

-- Migration 124/129's hardening, redone explicitly for this new overload —
-- CREATE OR REPLACE introducing a new overload is a new grant-resolution
-- target, not something the original REVOKE/ALTER automatically covers.
REVOKE EXECUTE ON FUNCTION publish_company_qualitative_content(
  TEXT, JSONB, JSONB, JSONB, TEXT, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;

ALTER FUNCTION publish_company_qualitative_content(
  TEXT, JSONB, JSONB, JSONB, TEXT, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB
) SET search_path = public, pg_temp;
