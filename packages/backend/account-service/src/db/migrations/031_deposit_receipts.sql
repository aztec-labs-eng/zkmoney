-- The deposit receipts signed for sign-ups. Each lets one sweep lock AZTEC in the relay balance that
-- all users share, so the service caps how many are open: signed, not `landed` (the name has not
-- registered), and less than a hold past `valid_until`, which is in L1 seconds.
CREATE TABLE IF NOT EXISTS deposit_receipts (
  claim_nonce NUMERIC     NOT NULL,
  valid_until BIGINT      NOT NULL,
  name_hash   BYTEA       NOT NULL,
  landed      BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (claim_nonce, valid_until)
);
CREATE INDEX IF NOT EXISTS deposit_receipts_name_idx ON deposit_receipts (name_hash, valid_until);
CREATE INDEX IF NOT EXISTS deposit_receipts_valid_until_idx ON deposit_receipts (valid_until);
