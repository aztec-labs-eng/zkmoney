-- Name-bound tokens claimable by one identity that waive the `name_blocklist` check. Bearer: the
-- recipient's account derives from a passkey that does not exist yet, so `name_hash` is the only
-- binding before first presentation.
-- Only SHA-256(token) is stored, so a dump cannot be replayed.
CREATE TABLE IF NOT EXISTS name_grants (
  token_hash BYTEA PRIMARY KEY,
  name_hash  BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ,
  used_by    TEXT,
  CONSTRAINT name_grants_usage_consistent CHECK (
    (used_at IS NULL AND used_by IS NULL)
    OR (used_at IS NOT NULL AND used_by IS NOT NULL AND used_by <> '')
  )
);

CREATE INDEX IF NOT EXISTS name_grants_name_hash_idx ON name_grants (name_hash);
