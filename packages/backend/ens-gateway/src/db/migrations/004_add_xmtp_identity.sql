-- 004_add_xmtp_identity.sql
--
-- Folds the retiring xmtp-registry service into the ens-gateway user record.
-- One row, one identity — tag, L2 address, and XMTP binding live together.
--
-- xmtp_address: EIP-55 checksummed secp256k1 Ethereum-format EOA, deterministically
--               derived from the user's Aztec secret via
--               sha256("OBSIDION_XMTP_SIGNING:" || secret) mod n.
-- xmtp_inbox_id: XMTP-assigned inbox identifier returned from Client.create.
--
-- Both columns are nullable here to keep migration 004 non-breaking at the DB
-- level; the API layer enforces xmtp_address on /register-tag under the
-- single-coordinated-release deployment model.
--
-- Uniqueness is enforced case-insensitively (lower()) to sidestep EIP-55
-- checksum collisions while still storing the checksummed value for display.

BEGIN;

ALTER TABLE users
  ADD COLUMN xmtp_address  TEXT,
  ADD COLUMN xmtp_inbox_id TEXT;

-- Case-insensitive uniqueness on xmtp_address (partial index ignores NULLs).
CREATE UNIQUE INDEX idx_users_xmtp_address
  ON users (lower(xmtp_address))
  WHERE xmtp_address IS NOT NULL;

-- Fast reverse lookup: GET /resolve-xmtp/:xmtpAddress
-- The uniqueness index already provides lookup support; this is a comment
-- noting intentional reliance on idx_users_xmtp_address for the read path.

COMMIT;
