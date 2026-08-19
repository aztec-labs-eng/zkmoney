-- Paylink lifecycle events — append-only (no unique constraint: a genuine row can never be
-- destroyed or overwritten, though the unauthenticated route means anyone holding the link
-- fragment can derive paylink_ph and pre-insert a fabricated row that the earliest-row read dedup
-- then prefers — accepted for an internal funnel, and surfaced by paylink_conflicts_weekly).
-- Coarsening is schema-enforced: only the peppered pid, closed enums, a bucketed amount, and an
-- hour-truncated timestamp ever land here.
-- CHECKs mirror the route's zod enums so the closed sets hold even for a writer that bypasses it.
CREATE TABLE IF NOT EXISTS paylink_events (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  paylink_pid    TEXT NOT NULL,
  stage          TEXT NOT NULL CHECK (stage IN ('created', 'claimed', 'refunded')),
  flavor         TEXT NOT NULL CHECK (flavor IN ('direct', 'email', 'zk')),
  amount_bucket  TEXT NOT NULL CHECK (
                   amount_bucket IN ('<5', '<10', '<50', '<100', '<500', '<1k', '>=1k')
                 ),
  app_version    TEXT,
  pepper_version SMALLINT NOT NULL DEFAULT 1,
  ts_hour        TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS paylink_events_stage_ts_hour_idx ON paylink_events (stage, ts_hour);
