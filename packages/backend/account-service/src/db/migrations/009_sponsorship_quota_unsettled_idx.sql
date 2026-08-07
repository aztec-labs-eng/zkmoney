-- The terminalizing pass reads unsettled rows oldest-first across every subject, so the existing
-- (subject, granted_at) index cannot serve it: without this, a bounded LIMIT still costs a scan and
-- sort of the whole eligible backlog, which grows until the statement timeout stops it draining.
--
-- Partial on the predicate the pass filters by, so the index carries only rows that can be swept —
-- normally near-empty, since a settled row leaves it on the next write.
--
-- CONCURRENTLY because a plain build locks out every INSERT/UPDATE on the ledger while it scans, and
-- the migrator inherits the pool's statement timeout — on a populated table that either stalls
-- sponsorship traffic or aborts the migration outright. Safe here only because migrate.ts sends each
-- file as one query, so this never runs inside a transaction block.
CREATE INDEX CONCURRENTLY IF NOT EXISTS sponsorship_quota_unsettled_granted_idx
  ON sponsorship_quota (granted_at)
  WHERE sponsored_at IS NULL;
