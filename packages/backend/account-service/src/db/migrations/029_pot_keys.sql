-- Each account's published pot-signing key, keyed by its lowercased bootstrap address. The record
-- signs itself; readers verify it against the Registry, so a row here is a claim, not a fact.
CREATE TABLE IF NOT EXISTS pot_keys (
  bootstrap     TEXT PRIMARY KEY,
  chain_id      BIGINT NOT NULL,
  pubkey        TEXT NOT NULL,
  signature     TEXT NOT NULL,
  key_signature TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
