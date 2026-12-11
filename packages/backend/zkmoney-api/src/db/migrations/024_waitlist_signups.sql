-- The app waitlist from marketing-web's /mobile-waitlist/ page: one row per email, lowercased by the
-- route. `source` is the visit's traffic source, which the route keeps to its WAITLIST_SOURCES.
CREATE TABLE IF NOT EXISTS waitlist_signups (
  email      TEXT PRIMARY KEY CHECK (email = lower(email) AND length(email) <= 254),
  source     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
