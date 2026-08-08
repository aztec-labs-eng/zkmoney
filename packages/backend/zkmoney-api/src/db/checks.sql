-- Applied by db-migration-check.sh after migrating. The reporting role's reach IS the privacy
-- design: it may read the k-anonymous weekly views and nothing that would let it recover a single
-- paylink, so both halves are asserted, not just the grant.
DO $$
DECLARE
  readable text[] := ARRAY[
    'paylink_funnel_weekly', 'paylink_time_to_claim_weekly', 'paylink_expired_weekly',
    'paylink_orphan_claims_weekly', 'paylink_conflicts_weekly'
  ];
  forbidden text[] := ARRAY['paylink_events', 'paylink_events_deduped', 'events', 'error_reports'];
  t text;
BEGIN
  FOREACH t IN ARRAY readable LOOP
    IF NOT has_table_privilege('zkmoney_reporting', t, 'SELECT') THEN
      RAISE EXCEPTION 'zkmoney_reporting cannot read %, so reporting is broken', t;
    END IF;
  END LOOP;

  FOREACH t IN ARRAY forbidden LOOP
    IF has_table_privilege('zkmoney_reporting', t, 'SELECT') THEN
      RAISE EXCEPTION 'zkmoney_reporting can read %, bypassing the k-anonymity floor', t;
    END IF;
  END LOOP;
END $$;
