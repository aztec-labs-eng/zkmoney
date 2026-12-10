-- A report row keeps only the UTC hour it arrived in. Its context names the step of the
-- action_failed event its device sent seconds before, so an exact time would join the report to that
-- device's analytics id. New rows take the hour from these defaults, whichever build writes them.
ALTER TABLE error_reports
  ALTER COLUMN created_at SET DEFAULT date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  ALTER COLUMN posthog_next_attempt_at SET DEFAULT date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

-- A row an earlier build stored gets what the route keeps now: every time cut to its hour, no user
-- agent, and a passkey snapshot with no user agent and its time cut to the hour, written as the
-- route writes it. A snapshot time in any other shape is dropped, and a snapshot that is not an
-- object is left as it is, so no stored value can make this fail on a later deploy. Each run catches
-- the rows an earlier build wrote since the last one. A row with a NULL report_environment is left
-- as it is, because legacy classification selects those rows by time.
UPDATE error_reports SET
  created_at = date_trunc('hour', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_next_attempt_at = date_trunc('hour', posthog_next_attempt_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_lease_until = date_trunc('hour', posthog_lease_until AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_delivered_at = date_trunc('hour', posthog_delivered_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  user_agent = NULL,
  diagnostics = CASE WHEN jsonb_typeof(diagnostics) = 'object' THEN
    (diagnostics - 'takenAt')
    || CASE WHEN jsonb_typeof(diagnostics->'device') = 'object'
         THEN jsonb_build_object('device', (diagnostics->'device') - 'userAgent') ELSE '{}' END
    || CASE WHEN diagnostics->>'takenAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?Z$'
         THEN jsonb_build_object('takenAt', left(diagnostics->>'takenAt', 13) || ':00:00.000Z') ELSE '{}' END
  ELSE diagnostics END
WHERE report_environment IS NOT NULL AND (
  extract(epoch FROM created_at) % 3600 <> 0
  OR extract(epoch FROM posthog_next_attempt_at) % 3600 <> 0
  OR extract(epoch FROM posthog_lease_until) % 3600 <> 0
  OR extract(epoch FROM posthog_delivered_at) % 3600 <> 0
  OR user_agent IS NOT NULL
  OR (jsonb_typeof(diagnostics->'device') = 'object' AND diagnostics->'device' ? 'userAgent')
  OR diagnostics->>'takenAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:00:00[.]000Z$'
);
