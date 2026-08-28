-- Durable ledger of the operator-signed registration terms issued per name: one row per name_hash,
-- with the quoted fee/min_deposit recorded at first issuance so a re-sign reproduces identical
-- values (only the deadline may refresh). `reduced` marks the campaign rows ("first Y names free",
-- capped by ACCOUNT_FREE_WAIVER_MAX); standard-schedule issuances get rows too, because nonce is
-- the SignedTerms' on-chain single-use nonce — one global namespace across ALL signed terms, hence
-- the unique index.
--
-- Re-run-safe via migrate.ts's skip heuristic: on a database where this already applied, the first
-- RENAME fails with "does not exist" and the whole file is skipped.
--
-- Pre-existing waiver_grants rows were binary free-registration grants: fee 0 / min_deposit 0 /
-- reduced TRUE is exactly the schedule they were promised.
ALTER TABLE waiver_grants RENAME TO terms_grants;
ALTER INDEX waiver_grants_nonce_idx RENAME TO terms_grants_nonce_idx;
ALTER TABLE terms_grants
  ADD COLUMN fee         NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN min_deposit NUMERIC NOT NULL DEFAULT 0,
  ADD COLUMN reduced     BOOLEAN NOT NULL DEFAULT TRUE;
-- Defaults exist only to backfill; new rows must state their schedule explicitly.
ALTER TABLE terms_grants
  ALTER COLUMN fee DROP DEFAULT,
  ALTER COLUMN min_deposit DROP DEFAULT,
  ALTER COLUMN reduced DROP DEFAULT;
