-- Migration 133: vault_links — Nuvos Financial Intelligence Graph, Fase 1
--
-- Deliberately NOT a generic graph-edge table. Fase 0's architecture
-- review (docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE0.md) found that
-- most relations Nuvos needs (position<->thesis, thesis<->graph events)
-- already resolve for free by shared ticker — investment_graph_events,
-- user_investment_theses and library_items all key off (user_id, ticker)
-- already. A relations table only earns its keep for the cases a shared
-- ticker can't express. Of the three approved in this Fase 1 (thesis
-- version, financial goal, multi-ticker comparison), only the first two
-- have real content to point at today:
--   - user_investment_theses has real rows with a real UUID per version.
--   - user_financial_goals has real rows with a real UUID.
--   - A "multi-company/multi-ETF comparison" item does not exist yet —
--     ETF Intelligence has no persistence at all (Fase 0 §2.5) and no
--     library_items content type represents a comparison today. Adding
--     a to_type value for it now would be exactly the kind of
--     structure-with-no-functional-path this project's quality bar
--     rejects. DEFERRED to whichever phase first builds comparison
--     persistence — adding a CHECK value then is the same one-line
--     additive pattern migration 116 used, not a new migration shape.
--
-- Ownership integrity for from_item_id/to_ref is enforced in
-- app/services/vault_links_service.py (a cross-table ownership check
-- can't be expressed in a CHECK constraint), not just by RLS — RLS alone
-- would let a user link their own library_item to a to_ref UUID that
-- happens to belong to someone else's thesis/goal row, since to_ref is
-- just a TEXT value with no FK (it has to be TEXT because it can point at
-- two different tables depending on to_type).

CREATE TABLE IF NOT EXISTS vault_links (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  from_item_id UUID NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  to_type      TEXT NOT NULL CHECK (to_type IN ('thesis_version', 'goal')),
  to_ref       TEXT NOT NULL,  -- user_investment_theses.id or user_financial_goals.id, as text
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (from_item_id, to_type, to_ref)
);

CREATE INDEX IF NOT EXISTS idx_vault_links_user_from ON vault_links (user_id, from_item_id);
CREATE INDEX IF NOT EXISTS idx_vault_links_user_to   ON vault_links (user_id, to_type, to_ref);

ALTER TABLE vault_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vault_links_self ON vault_links;
CREATE POLICY vault_links_self ON vault_links
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

COMMENT ON TABLE vault_links IS
  'Narrow-scope relations for Nuvos Vault: library_item -> thesis_version | goal. Multi-ticker comparison links deferred until comparison content exists (see Fase 0 doc). Ownership across from_item_id/to_ref is enforced in vault_links_service.py, not by a DB constraint.';
