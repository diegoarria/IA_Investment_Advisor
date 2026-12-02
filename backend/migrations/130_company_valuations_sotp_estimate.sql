-- Migration 130: company_valuations.sotp_estimate
--
-- Adds a column to persist the complementary Sum-of-the-Parts (SOTP)
-- conglomerate valuation (app/services/valuation/sotp_engine.py) alongside
-- the existing GQV/residual-income fields on the SAME row. Purely
-- additive, nullable, no default — mirrors the discipline of migration
-- 128 (company_qualitative_content's 7 summary fields).
--
-- `sotp_estimate` NEVER replaces `intrinsic_value_usd`/`assumptions`/
-- `validation_status` — those keep coming from whichever engine
-- (fundamental_analysis_service.py's routing) normally computes them.
-- This column is additive context only, written exclusively by
-- sotp_engine.persist_sotp_estimate(), which updates ONLY this column.
--
-- NOT APPLIED to production as part of this change — file only, pending
-- Diego's explicit go-ahead to run it.

ALTER TABLE company_valuations
  ADD COLUMN IF NOT EXISTS sotp_estimate JSONB;
