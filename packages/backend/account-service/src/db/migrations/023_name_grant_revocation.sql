-- Operator-facing grant ids make revocation possible without retaining or recovering the bearer
-- token. Revoked grants stay in the ledger, while the partial unique index permits a replacement
-- grant for the same name only after the previous one has been revoked.
ALTER TABLE name_grants
  ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS name_grants_id_idx ON name_grants (id);

CREATE UNIQUE INDEX IF NOT EXISTS name_grants_active_name_hash_idx
  ON name_grants (name_hash)
  WHERE revoked_at IS NULL;
