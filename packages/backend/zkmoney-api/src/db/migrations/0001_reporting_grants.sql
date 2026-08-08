-- The reporting group role is created master-side (rds-bootstrap.sh ensure_roles,
-- postgres-init.sh locally): the per-service LOGIN role running this migration has no
-- CREATEROLE, so creating it here would abort the whole file with 42501. Grant only when it
-- exists, so a database provisioned without it still gets the views.
-- Views execute with their owner's privileges, so the role needs no table access.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'zkmoney_reporting') THEN
    EXECUTE 'GRANT SELECT ON paylink_funnel_weekly, paylink_time_to_claim_weekly,
      paylink_expired_weekly, paylink_orphan_claims_weekly, paylink_conflicts_weekly
      TO zkmoney_reporting';
    EXECUTE 'REVOKE ALL ON paylink_events, paylink_events_deduped FROM zkmoney_reporting';
  ELSE
    RAISE WARNING 'zkmoney_reporting role absent; views created without grants. Create it as master, then re-run.';
  END IF;
END
$$;
