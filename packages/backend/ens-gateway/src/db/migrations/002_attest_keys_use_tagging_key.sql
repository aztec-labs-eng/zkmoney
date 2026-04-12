-- 002_attest_keys_use_tagging_key.sql
--
-- Decouple app_attest_keys from the users table. Attest keys are now anchored
-- on tagging_public_key (immutable identity) instead of user_id. This allows
-- device attestation to happen before user registration (tag claim).

BEGIN;

-- Add the new column
ALTER TABLE app_attest_keys ADD COLUMN tagging_public_key TEXT;

-- Backfill from existing user_id -> users.tagging_public_key
UPDATE app_attest_keys
SET tagging_public_key = u.tagging_public_key
FROM users u
WHERE app_attest_keys.user_id = u.id;

-- Remove orphaned rows (user_id with no matching users row) that
-- would violate the NOT NULL constraint. These are dangling device
-- attestations with no resolvable identity.
DELETE FROM app_attest_keys WHERE tagging_public_key IS NULL;

-- Make it NOT NULL now that existing rows are backfilled
ALTER TABLE app_attest_keys ALTER COLUMN tagging_public_key SET NOT NULL;

-- Drop the old foreign key column
ALTER TABLE app_attest_keys DROP COLUMN user_id;

-- Index for lookups by tagging key
DROP INDEX IF EXISTS idx_app_attest_keys_user_id;
CREATE INDEX idx_app_attest_keys_tagging_key
  ON app_attest_keys (tagging_public_key);

COMMIT;
