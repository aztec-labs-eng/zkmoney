-- Forwarding cursor for the degraded paylink → PostHog copy. Single row: the highest
-- paylink_events.id PostHog acknowledged. The job processes rows as a contiguous id prefix (stopping
-- at the first row still inside the 24h delay), so nothing behind the cursor is ever unshipped —
-- no ordering assumption between ids and ts_hour is needed.
CREATE TABLE IF NOT EXISTS posthog_paylink_cursor (
  id                BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  last_forwarded_id BIGINT NOT NULL DEFAULT 0
);

INSERT INTO posthog_paylink_cursor (id, last_forwarded_id)
VALUES (TRUE, 0)
ON CONFLICT (id) DO NOTHING;

-- The forward job's time-to-claim lookup fetches the earliest 'created' row per pid; the table's
-- (stage, ts_hour) index doesn't serve a pid-keyed probe.
-- The build blocks inserts for its duration (the runner wraps each file in one transaction, so
-- CONCURRENTLY can't run here). If the table has grown enough for that to hurt, pre-create the
-- index CONCURRENTLY by hand before deploying — IF NOT EXISTS then makes this a no-op.
CREATE INDEX IF NOT EXISTS paylink_events_pid_stage_idx ON paylink_events (paylink_pid, stage);
