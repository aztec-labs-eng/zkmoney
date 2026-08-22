-- no-transaction
-- The terminalizing pass reads unsettled rows oldest-first across every subject, so the existing
-- (subject, granted_at) index cannot serve it: without this, a bounded LIMIT still costs a scan and
-- sort of the whole eligible backlog, which grows until the statement timeout stops it draining.
--
-- Partial on the predicate the pass filters by, so the index carries only rows that can be swept —
-- normally near-empty, since a settled row leaves it on the next write.
--
-- CONCURRENTLY because a plain build locks out every INSERT/UPDATE on the ledger while it scans —
-- on a populated table that either stalls sponsorship traffic or aborts the migration outright.
-- CONCURRENTLY cannot run inside a transaction block, hence the no-transaction marker (first line),
-- which also requires this file to stay a single statement.
CREATE INDEX CONCURRENTLY IF NOT EXISTS sponsorship_quota_unsettled_granted_idx
  ON sponsorship_quota (granted_at)
  WHERE sponsored_at IS NULL;
