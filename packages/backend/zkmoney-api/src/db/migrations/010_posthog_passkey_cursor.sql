-- State for the hourly PostHog copy of passkey_ceremony rows not from the wallet. Single row:
-- next_hour is the start of the oldest UTC hour not yet sent, last_id the highest events.id sent
-- (rows below next_hour above it were never sent), uuid_key the HMAC key that turns a row id into
-- its event uuid, and attempts/last_error the state of an hour PostHog keeps refusing.
CREATE TABLE IF NOT EXISTS posthog_passkey_cursor (
  id         BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  next_hour  TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z',
  last_id    BIGINT NOT NULL DEFAULT 0,
  uuid_key   TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

INSERT INTO posthog_passkey_cursor (id)
VALUES (TRUE)
ON CONFLICT (id) DO NOTHING;

-- The job's scans by hour read only these rows, however many other events share the range.
-- The build blocks inserts into events for its duration (the runner wraps each file in one
-- transaction, so CONCURRENTLY can't run here). If the table has grown enough for that to hurt,
-- pre-create the index CONCURRENTLY by hand before deploying with EXACTLY this name, columns and
-- WHERE clause: IF NOT EXISTS matches on the name alone, so an index built with any other
-- predicate silently leaves the job without one.
CREATE INDEX IF NOT EXISTS events_passkey_forward_idx ON events (created_at)
  WHERE event = 'passkey_ceremony' AND platform IS DISTINCT FROM 'web';
