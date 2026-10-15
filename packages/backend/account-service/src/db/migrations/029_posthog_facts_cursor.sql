-- Where each PostHog facts stream resumes (src/analytics/posthogFacts.ts). A stream's first pass
-- writes its row at that pass's settled time, so nothing older is sent.
CREATE TABLE IF NOT EXISTS posthog_facts_cursor (
  stream  TEXT PRIMARY KEY,
  last_ts TIMESTAMPTZ NOT NULL,
  last_id TEXT NOT NULL
);
