-- The four waitlist pages (/waitlist/, /mobile-app/, /card/, /beta/) share waitlist_signups: one
-- row per email, holding every list it joined and every interest it named. The app's list is the
-- default: a row from the /mobile-waitlist/ page, inserted before this migration or by a server that
-- predates it during the rollout, joined the app's list. The route always names its lists.
ALTER TABLE waitlist_signups
  ADD COLUMN IF NOT EXISTS lists TEXT[] NOT NULL DEFAULT '{app}',
  ADD COLUMN IF NOT EXISTS interests TEXT[] NOT NULL DEFAULT '{app}',
  ADD COLUMN IF NOT EXISTS phone_platform TEXT,
  ADD COLUMN IF NOT EXISTS card_region TEXT,
  ADD COLUMN IF NOT EXISTS feature_suggestion TEXT CHECK (char_length(feature_suggestion) <= 280),
  ADD COLUMN IF NOT EXISTS utm_source TEXT CHECK (char_length(utm_source) <= 100),
  ADD COLUMN IF NOT EXISTS utm_medium TEXT CHECK (char_length(utm_medium) <= 100),
  ADD COLUMN IF NOT EXISTS utm_campaign TEXT CHECK (char_length(utm_campaign) <= 100),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
