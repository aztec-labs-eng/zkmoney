-- The hourly PostHog job (posthog/passkeyForward.ts) also carries passkey_divergence, so its scans
-- by hour read this predicate. The build blocks inserts into events for its duration (the runner
-- wraps each file in one transaction, so CONCURRENTLY can't run here). If the table has grown
-- enough for that to hurt, pre-create the index CONCURRENTLY by hand before deploying with EXACTLY
-- this name, columns and WHERE clause: IF NOT EXISTS matches on the name alone. 010's and 014's
-- indexes stay: every run re-applies them, so dropping them here would rebuild them on the next
-- deploy.
CREATE INDEX IF NOT EXISTS events_identifier_free_forward_idx ON events (created_at)
  WHERE event IN ('passkey_ceremony', 'handoff_received', 'handoff_adopted', 'passkey_divergence') AND platform IS DISTINCT FROM 'web';
