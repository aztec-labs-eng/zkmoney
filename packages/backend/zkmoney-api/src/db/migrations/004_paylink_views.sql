-- Reporting views over paylink_events. The table is append-only and may contain fabricated
-- duplicates, so all reads go through a deduped base (min ts_hour per pid+stage) and every
-- reporting view aggregates by ISO week with a k-anonymity floor. The zkmoney_reporting role
-- can read the four weekly views only — never the table or the deduped base.

-- Duplicates collapse to the earliest hour per (pid, stage). min(amount_bucket) is an arbitrary
-- but deterministic pick when fabricated duplicates disagree.
CREATE OR REPLACE VIEW paylink_events_deduped AS
SELECT
  paylink_pid,
  stage,
  min(amount_bucket) AS amount_bucket,
  min(ts_hour) AS ts_hour
FROM paylink_events
WHERE pepper_version = 1 -- bump alongside ANALYTICS_PEPPER_VERSION on pepper rotation
GROUP BY paylink_pid, stage;

CREATE OR REPLACE VIEW paylink_funnel_weekly AS
SELECT
  date_trunc('week', ts_hour) AS week,
  stage,
  amount_bucket,
  count(DISTINCT paylink_pid) AS paylinks
FROM paylink_events_deduped
GROUP BY 1, 2, 3
HAVING count(DISTINCT paylink_pid) >= 5; -- k-anonymity, k=5

-- ts_hour is hour-truncated, so deltas have ±1h resolution: a sub-hour claim that crosses an hour
-- boundary lands in 1-24h by design. Negative deltas (claim recorded before create) are kept out of
-- the time buckets and surfaced as 'out_of_order'.
CREATE OR REPLACE VIEW paylink_time_to_claim_weekly AS
WITH pairs AS (
  SELECT
    cl.paylink_pid,
    date_trunc('week', cl.ts_hour) AS week,
    extract(epoch FROM (cl.ts_hour - c.ts_hour)) / 3600 AS delta_hours
  FROM paylink_events_deduped c
  JOIN paylink_events_deduped cl
    ON cl.paylink_pid = c.paylink_pid AND cl.stage = 'claimed'
  WHERE c.stage = 'created'
)
SELECT
  week,
  CASE
    WHEN delta_hours < 0 THEN 'out_of_order'
    WHEN delta_hours = 0 THEN 'same_hour'
    WHEN delta_hours <= 24 THEN '1-24h'
    WHEN delta_hours <= 72 THEN '1-3d'
    WHEN delta_hours <= 168 THEN '3-7d'
    ELSE '>7d'
  END AS bucket,
  count(DISTINCT paylink_pid) AS paylinks
FROM pairs
GROUP BY 1, 2
HAVING count(DISTINCT paylink_pid) >= 5; -- k-anonymity, k=5

-- 30 days mirrors CLAIM_WINDOW_SECONDS (30n * 86400n) in
-- packages/web-wallet/src/features/paylink/sponsoredPaylink.ts.
CREATE OR REPLACE VIEW paylink_expired_weekly AS
SELECT
  date_trunc('week', c.ts_hour) AS week,
  c.amount_bucket,
  count(DISTINCT c.paylink_pid) AS paylinks
FROM paylink_events_deduped c
WHERE c.stage = 'created'
  AND c.ts_hour < now() - interval '30 days'
  AND NOT EXISTS (
    SELECT 1 FROM paylink_events_deduped s
    WHERE s.paylink_pid = c.paylink_pid AND s.stage IN ('claimed', 'refunded')
  )
GROUP BY 1, 2
HAVING count(DISTINCT c.paylink_pid) >= 5; -- k-anonymity, k=5

-- Claims with no created sibling: the creator declined consent (or created pre-rollout). Makes
-- one-sided consent measurable.
CREATE OR REPLACE VIEW paylink_orphan_claims_weekly AS
SELECT
  date_trunc('week', cl.ts_hour) AS week,
  count(DISTINCT cl.paylink_pid) AS paylinks
FROM paylink_events_deduped cl
WHERE cl.stage = 'claimed'
  AND NOT EXISTS (
    SELECT 1 FROM paylink_events_deduped c
    WHERE c.paylink_pid = cl.paylink_pid AND c.stage = 'created'
  )
GROUP BY 1
HAVING count(DISTINCT cl.paylink_pid) >= 5; -- k-anonymity, k=5

-- CREATE ROLE has no IF NOT EXISTS; guard for idempotent re-runs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'zkmoney_reporting') THEN
    CREATE ROLE zkmoney_reporting;
  END IF;
END
$$;

-- Views execute with their owner's privileges, so the role needs no table access.
GRANT SELECT ON paylink_funnel_weekly, paylink_time_to_claim_weekly, paylink_expired_weekly,
  paylink_orphan_claims_weekly TO zkmoney_reporting;
REVOKE ALL ON paylink_events, paylink_events_deduped FROM zkmoney_reporting;
