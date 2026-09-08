-- Single-use tokens that waive the `name_blocklist` check for one name. Bearer: the recipient's
-- account derives from a passkey that does not exist yet, so `name_hash` is the only binding.
-- Only SHA-256(token) is stored, so a dump cannot be replayed.
CREATE TABLE IF NOT EXISTS name_grants (
  token_hash BYTEA PRIMARY KEY,
  name_hash  BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ,
  used_by    TEXT
);

CREATE INDEX IF NOT EXISTS name_grants_name_hash_idx ON name_grants (name_hash);
