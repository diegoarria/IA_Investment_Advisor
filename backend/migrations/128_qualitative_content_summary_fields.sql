-- Migration 128 (PREPARED ONLY — NOT applied to production in this pass,
-- per Diego's explicit scope for this step: "resuelve el esquema... No
-- migres todavía los JSON, no publiques empresas, no ejecutes cambios en
-- producción ni hagas deploy").
--
-- CONTEXT: the local dev fixtures at frontend/web/src/lib/previewContent/
-- (*.json, 80 tickers researched for the Radar 7-phase journey) carry 7
-- fields that company_qualitative_content (migrations 123/124/125/126)
-- has no column for:
--   sells_summary, sells_summary_en          -- "qué vende" plain-language
--   customers_summary, customers_summary_en  -- "quiénes son sus clientes"
--   moat_summary, moat_summary_en            -- plain-language moat recap
--     (separate from the existing `moat` JSONB array of structured
--     advantage entries — this is the short prose summary a reader sees
--     first, same relationship business_model_summary already has to
--     nothing else on this table)
--   business_model_summary_en                -- English translation of the
--     one summary field that DOES already have a Spanish column
--     (business_model_summary, migration 123) but never got an _en twin
--
-- Only 10 of the 80 tickers are published today; this migration does not
-- change that — it only makes room for the other 70 to eventually carry
-- the same level of editorial detail the dev preview already has,
-- including English, once content is actually synced (separate,
-- not-yet-authorized step) and reviewed/published per ticker as usual.
--
-- WHY 7 plain nullable TEXT columns, not a JSONB blob: every other
-- "plain-language prose" field on this table (business_model_summary) is
-- already its own TEXT column, not nested in a JSONB structure — these 7
-- are the same kind of content (free-form prose, one value per ticker
-- version, no sub-structure to query by), so the simplest consistent
-- choice is to match that existing convention exactly rather than invent
-- a second shape for the same kind of data. TEXT (not VARCHAR(n)): same
-- type already used for business_model_summary, and real content varies
-- widely in length (business_model_summary_en runs up to ~6,200 chars for
-- at least one ticker in the 80-fixture set) — a length cap here would be
-- an arbitrary new constraint this table has never had.
--
-- Safety: every new column is NULLABLE with NO default value. In
-- Postgres, adding a nullable column with no default (or a constant
-- non-volatile default, which this migration doesn't even use) is a
-- metadata-only change — it does not rewrite a single existing row or
-- touch any existing data. The 10 currently-published rows (and every
-- draft/superseded version beneath them) come out of this migration
-- byte-for-byte identical except for the 7 new columns reading NULL,
-- exactly like `leadership`/`industry` did for every pre-migration-126 row.
--
-- Deliberately NOT part of this migration (separate, later, explicitly
-- authorized steps): no change to publish_company_qualitative_content()
-- or create_draft()/mark_reviewed()/publish_version() in
-- qualitative_content_service.py to read/write these 7 columns, no RLS
-- change (none needed — the existing
-- company_qualitative_content_read_published policy already covers the
-- whole row, these columns included, automatically, same reasoning
-- migration 126 used for leadership/industry), and no backfill of any
-- ticker's content.
--
-- Rollback: ALTER TABLE company_qualitative_content
--   DROP COLUMN IF EXISTS business_model_summary_en,
--   DROP COLUMN IF EXISTS sells_summary,
--   DROP COLUMN IF EXISTS sells_summary_en,
--   DROP COLUMN IF EXISTS customers_summary,
--   DROP COLUMN IF EXISTS customers_summary_en,
--   DROP COLUMN IF EXISTS moat_summary,
--   DROP COLUMN IF EXISTS moat_summary_en;
-- (Safe — all 7 are nullable additive columns; dropping them loses no
-- business_model_summary/moat/risks/leadership/industry history.)

ALTER TABLE company_qualitative_content
  ADD COLUMN IF NOT EXISTS business_model_summary_en TEXT,
  ADD COLUMN IF NOT EXISTS sells_summary              TEXT,
  ADD COLUMN IF NOT EXISTS sells_summary_en           TEXT,
  ADD COLUMN IF NOT EXISTS customers_summary          TEXT,
  ADD COLUMN IF NOT EXISTS customers_summary_en       TEXT,
  ADD COLUMN IF NOT EXISTS moat_summary               TEXT,
  ADD COLUMN IF NOT EXISTS moat_summary_en            TEXT;
