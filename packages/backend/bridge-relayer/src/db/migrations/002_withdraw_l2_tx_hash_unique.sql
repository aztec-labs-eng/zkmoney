-- 002_withdraw_l2_tx_hash_unique.sql
--
-- Server-side idempotency for POST /withdraw.
--
-- Client-side dedupe (WithdrawalStore keyed on l2TxHash) is the only guard
-- today — but three leaks exist:
--   (a) in-memory map read before store.load() on submit(),
--   (b) resumeAll re-POSTing records with transient missing jobId,
--   (c) multi-device race where both copies of the app resume-submit.
--
-- A partial unique index on LOWER(params->>'l2TxHash') for withdraw-type
-- jobs lets the route do INSERT-then-on-conflict-SELECT so the SAME jobId
-- is returned to all colliders. Case-insensitive to mirror client-side
-- lowercase keying. Scoped to type='withdraw' via a WHERE clause so sweep
-- jobs (no l2TxHash) are unaffected.

BEGIN;

CREATE UNIQUE INDEX idx_relayer_jobs_withdraw_l2txhash
  ON relayer_jobs ((LOWER(params->>'l2TxHash')))
  WHERE type = 'withdraw';

COMMIT;
