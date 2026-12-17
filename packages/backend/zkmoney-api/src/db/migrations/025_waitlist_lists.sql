-- The four waitlist pages (/waitlist/, /mobile-app/, /card/, /beta/) share waitlist_signups: one
-- row per email, holding every list it joined and every interest it named. Rows from the
-- /mobile-waitlist/ page, which predates these columns, joined the app's list.
ALTER TABLE waitlist_signups
  ADD COLUMN IF NOT EXISTS lists TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS interests TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS phone_platform TEXT,
  ADD COLUMN IF NOT EXISTS card_region TEXT,
  ADD COLUMN IF NOT EXISTS feature_suggestion TEXT CHECK (char_length(feature_suggestion) <= 280),
  ADD COLUMN IF NOT EXISTS utm_source TEXT CHECK (char_length(utm_source) <= 100),
  ADD COLUMN IF NOT EXISTS utm_medium TEXT CHECK (char_length(utm_medium) <= 100),
  ADD COLUMN IF NOT EXISTS utm_campaign TEXT CHECK (char_length(utm_campaign) <= 100),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE waitlist_signups SET lists = '{app}', interests = '{app}' WHERE lists = '{}';

CREATE INDEX IF NOT EXISTS waitlist_signups_created_at_idx ON waitlist_signups (created_at DESC);
