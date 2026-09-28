-- The hourly PostHog job (posthog/passkeyForward.ts) also carries the wallet's hand-off
-- diagnostics, so its scans by hour read this predicate. The build blocks inserts into events for
-- its duration (the runner wraps each file in one transaction, so CONCURRENTLY can't run here).
-- If the table has grown enough for that to hurt, pre-create the index CONCURRENTLY by hand before
-- deploying with EXACTLY this name, columns and WHERE clause: IF NOT EXISTS matches on the name
-- alone. 010's index stays: every run re-applies 010, so dropping it here would rebuild it on the
-- next deploy.
CREATE INDEX IF NOT EXISTS events_signup_forward_idx ON events (created_at)
  WHERE event IN ('passkey_ceremony', 'handoff_received', 'handoff_adopted') AND platform IS DISTINCT FROM 'web';
