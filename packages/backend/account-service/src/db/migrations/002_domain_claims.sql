-- Durable, two-phase, idempotent ledger for domain-owner NameClaim signatures.
--
-- One live grant per (device, name). RESERVE before sign, ISSUE after, so a
-- crash between can't leak an unrecorded signature. The request's nonce + the
-- deadline are stored at RESERVE time and replayed on an in-window retry under
-- that nonce. Retention is bounded — see PgClaimStore.cleanupExpired, which drops
-- rows once both the chain deadline and the wall-clock floor have lapsed.
--
-- lease_expires_at (plan U5): distinguishes a still-in-flight first attempt
-- (lease live -> 409) from an abandoned one (lease expired, deadline still
-- valid -> re-drive the sign with the SAME nonce). attempts caps post-expiry
-- reissue churn.
CREATE TABLE IF NOT EXISTS domain_claims (
  key_id           TEXT        NOT NULL,  -- attesting device (App-Attest keyId)
  name_hash        BYTEA       NOT NULL,  -- the Registry name being claimed
  user_address     BYTEA       NOT NULL,  -- the L1 account authorized to claim it
  nonce            NUMERIC     NOT NULL,  -- the NameClaim nonce the request names
  deadline         BIGINT      NOT NULL,  -- EIP-712 NameClaim deadline (unix seconds)
  status           TEXT        NOT NULL,  -- 'reserved' (pre-sign) | 'issued' (post-sign)
  signature        BYTEA,                 -- NULL while 'reserved'; the domainOwner sig once 'issued'
  attempts         INT         NOT NULL DEFAULT 0,
  lease_expires_at TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, name_hash)
);
