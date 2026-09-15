-- NULL environment holds legacy reports until their origin is established by an operator.
ALTER TABLE error_reports
  ADD COLUMN IF NOT EXISTS report_environment TEXT CHECK (report_environment IN ('staging', 'production')),
  ADD COLUMN IF NOT EXISTS posthog_uuid UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS posthog_payload JSONB,
  ADD COLUMN IF NOT EXISTS posthog_historical BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS posthog_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS posthog_next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS posthog_lease_token UUID,
  ADD COLUMN IF NOT EXISTS posthog_lease_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS posthog_delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS posthog_last_error TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS error_reports_posthog_uuid_idx ON error_reports (posthog_uuid);
CREATE INDEX IF NOT EXISTS error_reports_pending_idx
  ON error_reports (report_environment, posthog_next_attempt_at, id)
  WHERE posthog_delivered_at IS NULL;
