BEGIN;

-- Privacy refactor: sender_address → sender_hash + encrypted_sender
--
-- DESTRUCTIVE: truncates existing v1 data because raw addresses cannot be
-- losslessly converted to domain-separated hashes. This is acceptable for
-- pre-production; a production migration would need a backfill strategy.

-- ── Clear v1 data (cannot convert raw addresses to hashes) ────────────────────
TRUNCATE transfer_events, device_keys RESTART IDENTITY CASCADE;

-- ── device_keys: replace raw sender_address with sender_hash ──────────────────

-- Drop indexes that reference sender_address
DROP INDEX IF EXISTS idx_device_keys_sender;
DROP INDEX IF EXISTS idx_device_keys_sender_pubkey;

-- Rename column and adjust type
ALTER TABLE device_keys RENAME COLUMN sender_address TO sender_hash;
ALTER TABLE device_keys ALTER COLUMN sender_hash TYPE VARCHAR(64);

-- Recreate indexes with new column name
CREATE INDEX idx_device_keys_sender ON device_keys (network, sender_hash);
CREATE UNIQUE INDEX idx_device_keys_sender_pubkey ON device_keys (network, sender_hash, device_public_key);

-- ── transfer_events: replace sender_address with sender_hash + encrypted_sender

-- Drop indexes that reference sender_address
DROP INDEX IF EXISTS idx_transfer_events_sender_recipient;

-- Rename and adjust sender column
ALTER TABLE transfer_events RENAME COLUMN sender_address TO sender_hash;
ALTER TABLE transfer_events ALTER COLUMN sender_hash TYPE VARCHAR(64);

-- Add encrypted_sender column
ALTER TABLE transfer_events ADD COLUMN encrypted_sender TEXT NOT NULL DEFAULT '';

-- Recreate unique index with new column name
CREATE UNIQUE INDEX idx_transfer_events_sender_recipient
  ON transfer_events (network, sender_hash, recipient_hash);

COMMIT;
