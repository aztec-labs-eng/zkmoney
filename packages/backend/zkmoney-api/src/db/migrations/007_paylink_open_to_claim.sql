-- Open→claim conversion, the gated precision counterpart to PostHog's degraded lifecycle funnel.
-- Adds the join the per-stage funnel view (which excludes link_opened) can't express: of the links
-- opened in a week, how many were ever claimed. Same conventions as 004 — deduped base, ISO-week
-- aggregation, k=5, readable only by zkmoney_reporting.
--
-- Both counts publish as k=5 FLOORS — rounded down to a multiple of 5; the true value is in
-- [value, value+4]. Cell-local masking is not enough here: other granted views publish exact claim
-- counts (paylink_funnel_weekly's claimed cells, paylink_time_to_claim_weekly's buckets), and an
-- exact opened beside an exact external claimed reveals the unclaimed complement by subtraction.
-- With opened floored, certifying a sub-5 complement against ANY exact claim count C needs
-- floor ≥ C+1 (to prove a non-claimer exists) and floor ≤ C (to bound the group under 5) at once —
-- impossible. Flooring is unconditional, so the masking pattern itself signals nothing, and the
-- near-100% regime stays readable: 20 opened / 19 claimed reports 20 / 15, a true lower bound,
-- never NULL.
--
-- The claim must not land in an earlier hour than the open — a reopened already-claimed link must
-- not count as conversion. Ordering has hour resolution (ts_hour is all the table stores): a
-- same-hour claim counts as after, the same ±1h semantics as paylink_time_to_claim_weekly's
-- same_hour bucket.
--
-- DROP+CREATE rather than OR REPLACE so a redeploy can change the column set; the runner executes
-- the file as one transaction, so there is no absent-view window and the grant below re-applies
-- atomically.
DROP VIEW IF EXISTS paylink_open_to_claim_weekly;
CREATE VIEW paylink_open_to_claim_weekly AS
SELECT
  week,
  flavor,
  (opened / 5) * 5 AS opened,
  (claimed / 5) * 5 AS claimed
FROM (
  SELECT
    date_trunc('week', o.ts_hour) AS week,
    o.flavor,
    count(DISTINCT o.paylink_pid) AS opened,
    count(DISTINCT o.paylink_pid) FILTER (
      WHERE EXISTS (
        SELECT 1 FROM paylink_events_deduped cl
        WHERE cl.paylink_pid = o.paylink_pid AND cl.stage = 'claimed'
          AND cl.ts_hour >= o.ts_hour
      )
    ) AS claimed
  FROM (
    -- Earliest open per pid; flavor comes from the same row, mirroring the deduped base's
    -- same-row rule (paylink_events_deduped doesn't carry flavor, hence the inline dedup).
    SELECT DISTINCT ON (paylink_pid)
      paylink_pid, flavor, ts_hour
    FROM paylink_events
    WHERE stage = 'link_opened'
    ORDER BY paylink_pid, ts_hour, flavor
  ) o
  GROUP BY 1, 2
  HAVING count(DISTINCT o.paylink_pid) >= 5 -- k-anonymity, k=5
) gated;

-- Same guarded grant as 004: the reporting role is created master-side and may be absent locally.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'zkmoney_reporting') THEN
    EXECUTE 'GRANT SELECT ON paylink_open_to_claim_weekly TO zkmoney_reporting';
  ELSE
    RAISE WARNING 'zkmoney_reporting role absent; paylink_open_to_claim_weekly created without grants. Create it as master, then re-run.';
  END IF;
END
$$;
