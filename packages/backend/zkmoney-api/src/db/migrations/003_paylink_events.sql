-- Paylink lifecycle events — append-only (no unique constraint: fabricated rows must never displace
-- genuine ones; duplicates collapse at read time). Coarsening is schema-enforced: only the peppered
-- pid, closed enums, a bucketed amount, and an hour-truncated timestamp ever land here.
CREATE TABLE IF NOT EXISTS paylink_events (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  paylink_pid    TEXT NOT NULL,
  stage          TEXT NOT NULL,
  flavor         TEXT NOT NULL,
  amount_bucket  TEXT NOT NULL,
  app_version    TEXT,
  pepper_version SMALLINT NOT NULL DEFAULT 1,
  ts_hour        TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS paylink_events_stage_ts_hour_idx ON paylink_events (stage, ts_hour);
