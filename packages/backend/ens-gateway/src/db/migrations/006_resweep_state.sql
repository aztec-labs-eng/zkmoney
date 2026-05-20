-- 006_resweep_state.sql
--
-- Repeat-transfer resweep support. The gateway needs two new pieces of state
-- on stealth_addresses so the TransferListener + SweepReconciler can route
-- follow-up Transfer events on an already-swept address:
--
--   - status 'resweep_pending': a new bridge-token Transfer landed on an
--     already-deployed StealthDeposit and a /resweep job has been (or will
--     be) dispatched. Distinct from 'sweeping' so the reconciler can route
--     re-dispatch through /resweep rather than /sweep on recovery.
--
--   - resweep_requested BOOLEAN: set by the listener when ANOTHER Transfer
--     arrives while a sweep / resweep job is in flight. The reconciler
--     reads it on job completion and dispatches one follow-up /resweep
--     (clearing the flag) instead of marking the record 'swept'. The
--     contract enforces sweep-nonce ordering — the gateway just makes
--     sure the relayer gets one more attempt.

BEGIN;

-- Widen the status CHECK constraint to allow 'resweep_pending'.
ALTER TABLE stealth_addresses DROP CONSTRAINT IF EXISTS stealth_addresses_status_check;
ALTER TABLE stealth_addresses
  ADD CONSTRAINT stealth_addresses_status_check
  CHECK (status IN ('pending', 'sweeping', 'resweep_pending', 'swept', 'failed'));

ALTER TABLE stealth_addresses
  ADD COLUMN IF NOT EXISTS resweep_requested BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
