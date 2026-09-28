-- Reporting views over paylink_events. The table is append-only and may contain fabricated
-- duplicates, so all reads go through a deduped base (min ts_hour per pid+stage) and every
-- reporting view aggregates by ISO week with a k-anonymity floor. The zkmoney_reporting role
-- can read the four weekly views only — never the table or the deduped base.

-- Duplicates collapse to the earliest row per (pid, stage). DISTINCT ON keeps ts_hour and
-- amount_bucket from that SAME row — independent min()s would mix columns across rows, and
-- min(amount_bucket) on TEXT sorts lexicographically ('<10' < '<5'), not by value.
-- No pepper_version filter: pids from different peppers never collide, so filtering buys no
-- dedup correctness and a rotation would silently empty every view until this file was edited.
CREATE OR REPLACE VIEW paylink_events_deduped AS
SELECT DISTINCT ON (paylink_pid, stage)
  paylink_pid,
  stage,
  amount_bucket,
  ts_hour
FROM paylink_events
ORDER BY paylink_pid, stage, ts_hour, amount_bucket;

-- link_opened is excluded here, not in a later file: the runner replays every file per migrate,
-- and each file commits separately — an unfiltered definition here would republish exact
-- link_opened cells for the gap until a later file re-filtered them. Exact opened cells beside
-- exact claimed cells let the reporting role subtract a sub-k complement (6 opens next to 5
-- claims exposes the one non-claimer); open→claim conversion has its own k-floored view instead.
CREATE OR REPLACE VIEW paylink_funnel_weekly AS
SELECT
  date_trunc('week', ts_hour) AS week,
  stage,
  amount_bucket,
  count(DISTINCT paylink_pid) AS paylinks
FROM paylink_events_deduped
WHERE stage <> 'link_opened'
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

-- Links created more than 30 days ago with no observed claim or refund. 30 days is the longest
-- claim window the wallet offers (1, 7 or 30); the stored events carry no expiry, so a 1- or 7-day
-- link counts only once 30 days have passed. A claim or refund made without analytics consent is
-- never observed, so its link counts here too: read this as "unsettled as far as we saw".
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
-- Poisoning visibility: pids where the same stage carries contradictory rows (different amount
-- buckets). The route is unauthenticated and paylink_ph is derivable by any link holder, so a fabricated
-- pre-insert can win the earliest-row dedup — this view makes that measurable instead of silent.
-- Deliberately no k-anonymity floor: it counts contradictions, not user behavior, and suppressing
-- small counts would hide exactly the signal it exists for. `unknown` contradicts no range.
CREATE OR REPLACE VIEW paylink_conflicts_weekly AS
SELECT
  date_trunc('week', min_ts) AS week,
  count(*) AS conflicting_pid_stages
FROM (
  SELECT paylink_pid, stage, min(ts_hour) AS min_ts
  FROM paylink_events
  GROUP BY paylink_pid, stage
  HAVING count(DISTINCT amount_bucket) FILTER (WHERE amount_bucket <> 'unknown') > 1
) conflicts
GROUP BY 1;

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

-- The reporting group role is created master-side (rds-bootstrap.sh ensure_roles):
-- the per-service LOGIN role running this migration has no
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
