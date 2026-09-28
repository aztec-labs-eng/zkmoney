-- Delivery state for the acknowledged paylink → PostHog export: attempts and last_error describe a
-- batch PostHog keeps refusing (reset when one is acknowledged). last_forwarded_id now moves only
-- over acknowledged batches.
ALTER TABLE posthog_paylink_cursor ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posthog_paylink_cursor ADD COLUMN IF NOT EXISTS last_error TEXT;
