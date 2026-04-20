BEGIN;

-- XMTP identifiers: maps an Aztec-tag hash to the user's XMTP address/inbox.
--
-- `tag_hash` is computed client-side as:
--   SHA256("OBSIDION_XMTP_REGISTRY_V1:" || normalizedTag)
-- The server never sees the plaintext tag.
--
-- Registration is authenticated via Apple App Attest. The App Attest keyId is
-- recorded so re-registrations from the same device can update in place while
-- registrations from a different device are rejected with 409.

CREATE TABLE xmtp_identifiers (
  id                   SERIAL PRIMARY KEY,
  network              VARCHAR(20) NOT NULL,
  tag_hash             VARCHAR(64) NOT NULL,
  xmtp_address         VARCHAR(42) NOT NULL,
  xmtp_inbox_id        VARCHAR(128) NULL,
  app_attest_key_id    VARCHAR(128) NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Primary lookup: resolve tag_hash → xmtpAddress for a given network
CREATE UNIQUE INDEX idx_xmtp_identifiers_tag
  ON xmtp_identifiers (network, tag_hash);

-- Attestation keyId uniqueness: prevents the same App Attest key from
-- masquerading as multiple identities
CREATE UNIQUE INDEX idx_xmtp_identifiers_attest_key
  ON xmtp_identifiers (network, app_attest_key_id);

-- Optional reverse lookup: xmtpAddress → tag_hash (for future UX that wants to
-- show "who is this XMTP identity on Obsidion")
CREATE INDEX idx_xmtp_identifiers_address
  ON xmtp_identifiers (network, xmtp_address);

COMMIT;
