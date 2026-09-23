-- One waiver per paylink escrow. The nullifier is the golden ticket circuit's output: unique per
-- escrow note, never on chain. `subject` is the bootstrap address that redeemed it, so a repeat by
-- the same subject is idempotent and a repeat by another is refused.
CREATE TABLE IF NOT EXISTS golden_tickets (
  nullifier  BYTEA PRIMARY KEY,
  subject    TEXT NOT NULL,
  owner      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
