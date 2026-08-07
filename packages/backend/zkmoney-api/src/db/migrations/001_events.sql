-- Analytics events — append-only. Few indexed columns + payload jsonb.
-- No IP/country columns by design (privacy): IP is used transiently for rate limiting only and never stored.
CREATE TABLE IF NOT EXISTS events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event       TEXT NOT NULL,
  session_id  TEXT,
  platform    TEXT,
  app_version TEXT,
  user_agent  TEXT,
  payload     JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS events_event_created_at_idx ON events (event, created_at);
CREATE INDEX IF NOT EXISTS events_session_id_idx ON events (session_id);
