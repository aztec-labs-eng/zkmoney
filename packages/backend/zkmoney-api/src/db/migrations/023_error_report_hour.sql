-- A report row keeps only the UTC hour it arrived in, as routes/errorReports.ts stores it: with its
-- context, an exact time joins a report to its device's action_failed event. This truncates the time
-- columns of rows an earlier build wrote, and each run catches any row an earlier build has written
-- since. A row with a NULL report_environment keeps its exact time, because legacy classification
-- selects those rows by time; the first run after classification truncates it.
UPDATE error_reports SET
  created_at = date_trunc('hour', created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_next_attempt_at = date_trunc('hour', posthog_next_attempt_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_lease_until = date_trunc('hour', posthog_lease_until AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
  posthog_delivered_at = date_trunc('hour', posthog_delivered_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
WHERE report_environment IS NOT NULL AND (
  extract(epoch FROM created_at) % 3600 <> 0
  OR extract(epoch FROM posthog_next_attempt_at) % 3600 <> 0
  OR extract(epoch FROM posthog_lease_until) % 3600 <> 0
  OR extract(epoch FROM posthog_delivered_at) % 3600 <> 0
);
