-- Migration 134: llm_usage_log.retrieval_meta — Nuvos Financial
-- Intelligence Graph, Fase 4B (Arthur Contextual Intelligence)
--
-- Prepared per Diego's Fase 4B authorization (2026-12-18): a nullable,
-- additive JSONB column — never applied to remote Supabase from this
-- environment; staged here for whoever runs migrations against the real
-- project. No existing row is touched (DEFAULT NULL, no backfill).
--
-- Purpose: diagnostics for the NEW contextual-retrieval engine
-- (app/services/contextual_retrieval_service.py) — NOT a second cost/
-- budget system. The $ cost of any extra tokens the retrieved context
-- adds to a chat turn is already captured by this same table's existing
-- columns (input_tokens/cache_*_tokens/cost_usd) on the SAME row, because
-- it's part of the same Claude `system` the turn already sends — see
-- docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE4A.md §6. This column only
-- answers "what did the retrieval engine do for this turn", never "what
-- did it cost" (that's already answered by cost_usd on the same row).
--
-- Content is diagnostic only, deliberately bounded and never the
-- retrieved content itself:
--   {
--     "categories_queried": ["thesis_vigente:AAPL", "notas_guardadas:AAPL"],
--     "items_returned": {"thesis_vigente": 1, "notas_guardadas": 2},
--     "estimated_tokens": 410,
--     "truncated": false,
--     "latency_ms": 182.4,
--     "errors": []
--   }
-- Never: thesis text, note bodies, conversation content, or any other
-- field that isn't one of the five diagnostic keys above — enforced in
-- code by ContextualRetrievalResult.to_diagnostics() (see
-- contextual_retrieval_service.py), which is the ONLY place this column's
-- value is ever constructed.
--
-- Written only on the row for a turn where the retrieval engine actually
-- ran (Fase 4C's job — this engine is not wired into chat.py yet, Fase
-- 4B is deliberately isolated). Every other endpoint's row keeps
-- retrieval_meta = NULL, as it does today implicitly (the column doesn't
-- exist yet for them either).

ALTER TABLE llm_usage_log
  ADD COLUMN IF NOT EXISTS retrieval_meta JSONB;

COMMENT ON COLUMN llm_usage_log.retrieval_meta IS
  'Fase 4B (Financial Intelligence Graph) — diagnostic-only metadata from app.services.contextual_retrieval_service for this turn: categories_queried, items_returned, estimated_tokens, truncated, latency_ms, errors. Never conversation/thesis/document content. NULL for every row that did not go through contextual retrieval (all rows, until Fase 4C wires it in).';
