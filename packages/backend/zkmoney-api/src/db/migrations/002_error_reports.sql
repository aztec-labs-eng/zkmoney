-- User-submitted error reports (the error modal's Report button). Consent is the click itself, not
-- the analytics consent gate. Unlike events, message/detail are free text and may embed tags or
-- addresses — this is a debugging aid for user testing, not a permanent store: purge rows older
-- than ~90 days rather than letting it accumulate.
CREATE TABLE IF NOT EXISTS error_reports (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title       TEXT NOT NULL,
  message     TEXT NOT NULL,
  detail      TEXT,
  context     TEXT,
  session_id  TEXT,
  platform    TEXT,
  app_version TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS error_reports_created_at_idx ON error_reports (created_at);
