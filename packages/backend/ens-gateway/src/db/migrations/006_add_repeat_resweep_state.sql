-- 006_add_repeat_resweep_state.sql
--
-- Track repeat bridge-token transfers to an already-deployed stealth deposit
-- address so the gateway can dispatch another /resweep job.

BEGIN;

ALTER TABLE stealth_addresses
  ADD COLUMN resweep_requested BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE stealth_addresses
  DROP CONSTRAINT IF EXISTS stealth_addresses_status_check;

ALTER TABLE stealth_addresses
  ADD CONSTRAINT stealth_addresses_status_check
  CHECK (status IN ('pending', 'sweeping', 'resweep_pending', 'swept', 'failed'));

COMMIT;
