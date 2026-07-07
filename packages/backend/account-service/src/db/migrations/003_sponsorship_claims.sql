-- Durable, two-phase, idempotent ledger for paymaster sponsorship grants (a1).
--
-- One live grant per (device, name). RESERVE before the sponsor signs, ISSUE
-- after, so a crash between can't leak an unrecorded grant. Shares the hardened
-- lifecycle of domain_claims (PgClaimStore.decideRow); the differences:
--   - subject is `account` (the L1 OxideAccount being sponsored), not user_address;
--   - the payload is {paymaster_and_data, user_op_hash}. The paymaster sig binds
--     the WHOLE op, so an in-window replay returns the stored grant only when the
--     incoming op's user_op_hash (a stable fingerprint over the client-controlled
--     unsigned fields) exact-matches.
-- valid_until is the sponsorship validity window the sponsor signed for; finalize
-- guards on it so a stale finalize after a reissue is superseded.
CREATE TABLE IF NOT EXISTS sponsorship_claims (
  key_id             TEXT        NOT NULL,  -- attesting device (App-Attest keyId)
  name_hash          BYTEA       NOT NULL,  -- the Registry name being claimed
  account            BYTEA       NOT NULL,  -- the L1 OxideAccount being sponsored
  valid_until        NUMERIC     NOT NULL,  -- sponsorship validUntil (unix seconds)
  status             TEXT        NOT NULL,  -- 'reserved' (pre-sign) | 'issued' (post-sign)
  paymaster_and_data BYTEA,                 -- NULL while 'reserved'; the packed grant once 'issued'
  user_op_hash       BYTEA,                 -- request fingerprint over the client-controlled unsigned fields
  attempts           INT         NOT NULL DEFAULT 0,
  lease_expires_at   TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, name_hash)
);

-- Supports the per-device distinct-name quota count (§4.2 Sybil backstop).
CREATE INDEX IF NOT EXISTS sponsorship_claims_key_id_idx ON sponsorship_claims (key_id);
