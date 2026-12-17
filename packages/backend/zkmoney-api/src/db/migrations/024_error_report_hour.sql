-- A report row keeps only the UTC hour it arrived in. Its context names the step of the
-- action_failed event its device sent seconds before, so an exact time would join the report to
-- that device's analytics id. New rows take the hour from these defaults, whichever build writes them.
-- Guarded, so a replay takes no lock: ALTER TABLE only while either default is not yet the hour.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = 'error_reports'::regclass
      AND a.attname IN ('created_at', 'posthog_next_attempt_at')
      AND coalesce(pg_get_expr(d.adbin, d.adrelid), '') NOT LIKE '%date_trunc(%'
  ) THEN
    ALTER TABLE error_reports
      ALTER COLUMN created_at SET DEFAULT date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC',
      ALTER COLUMN posthog_next_attempt_at SET DEFAULT date_trunc('hour', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  END IF;
END $$;
