-- Per-device deploy ledger. /bundler/deploy pays gas from the operator's bundler
-- EOA (unrefunded), so reserveDeploy caps how many distinct account deploys one
-- attested device can trigger. One row per (device, bootstrap).
CREATE TABLE IF NOT EXISTS bundler_deploys (
  key_id      TEXT        NOT NULL,  -- attesting device (App-Attest keyId)
  bootstrap   BYTEA       NOT NULL,  -- the deploy's bootstrap (its distinct CREATE2 account seed)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, bootstrap)    -- a repeated deploy is idempotent, not a new count
);
CREATE INDEX IF NOT EXISTS bundler_deploys_key_id_idx ON bundler_deploys (key_id);
