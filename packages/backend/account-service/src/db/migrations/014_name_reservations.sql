-- Global name-uniqueness lock (registration-fee.md Campaign: "the claim server records the
-- reservation, refusing the name to anyone else"). domain_claims (002) keys on (key_id, name_hash)
-- — one row per device+name — so two different keyIds can each hold a live claim for the SAME name;
-- this table is the missing global lock, one row per name_hash regardless of who asks.
--
-- deadline mirrors the live NameClaim's deadline (chain time): a lapsed reservation frees the name
-- for a new key_id to take over. That IS the lease, so there is no separate lease column.
CREATE TABLE IF NOT EXISTS name_reservations (
  name_hash  BYTEA       PRIMARY KEY,
  key_id     TEXT        NOT NULL,  -- the credential subject holding the name (see domain_claims.key_id)
  deadline   BIGINT      NOT NULL,  -- unix seconds; past this, any key_id may take the name over
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Drives the reclamation sweep.
CREATE INDEX IF NOT EXISTS name_reservations_deadline_idx ON name_reservations (deadline);
