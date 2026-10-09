-- Burned past-user nullifiers, keyed as the eligibility circuit emits them. `subject` is the
-- bootstrap address that claimed; rows imported from the campaign have no subject and no root.
CREATE TABLE IF NOT EXISTS eligibility_claims (
  category    INTEGER NOT NULL,
  nullifier   BYTEA NOT NULL,
  subject     TEXT,
  merkle_root BYTEA,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (category, nullifier)
);
