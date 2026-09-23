-- Operator-facing grant ids make revocation possible without retaining or recovering the bearer
-- token. Revoked grants stay in the ledger. Migration 024 enforces one active grant per name after
-- any duplicate grants created under migration 019 have been reviewed and revoked deliberately.
ALTER TABLE name_grants
  ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS name_grants_id_idx ON name_grants (id);
