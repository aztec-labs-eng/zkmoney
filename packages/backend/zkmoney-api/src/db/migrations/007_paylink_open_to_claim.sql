-- Open→claim conversion, the gated precision counterpart to PostHog's degraded lifecycle funnel.
-- `link_opened` rows (006) flow into paylink_funnel_weekly automatically (it groups by stage);
-- this view adds the join the funnel view can't express: of the links opened in a week, how many
-- were ever claimed. Same conventions as 004 — deduped base, ISO-week aggregation, k=5 floor,
-- readable only by zkmoney_reporting.
--
-- The claimed count is k-protected on BOTH cohorts, without going dark in the near-100% regime a
-- healthy product lives in:
--   · exact     — when each cohort (claimed, unclaimed) is empty or ≥5;
--   · floored   — when 1–4 links are unclaimed: `claimed` reports the lower bound opened − 5
--                 (claimed_is_floor = true), so the implied unclaimed remainder is always ≥5 and
--                 no exact sub-k count is ever published. Only used when the bound itself is ≥5
--                 (opened ≥ 10); tinier weeks stay suppressed.
--   · NULL      — when claimed is 1–4 (claimed_is_floor NULL): a suppressed cell still tells the
--                 reader "1–4", which is exactly the k-anonymity promise — you can't tell 1 from 4.
-- The claim must not land in an earlier hour than the open — a reopened already-claimed link must
-- not count as conversion. Ordering has hour resolution (ts_hour is all the table stores): a
-- same-hour claim counts as after, the same ±1h semantics as paylink_time_to_claim_weekly's
-- same_hour bucket.
CREATE OR REPLACE VIEW paylink_open_to_claim_weekly AS
SELECT
  week,
  flavor,
  opened,
  CASE
    WHEN (claimed = 0 OR claimed >= 5)
     AND (opened - claimed = 0 OR opened - claimed >= 5)
    THEN claimed                                          -- exact
    WHEN opened - claimed BETWEEN 1 AND 4
     AND opened - 5 >= 5
    THEN opened - 5                                       -- lower bound: remainder reads as 5
  END AS claimed,
  CASE
    WHEN (claimed = 0 OR claimed >= 5)
     AND (opened - claimed = 0 OR opened - claimed >= 5)
    THEN FALSE
    WHEN opened - claimed BETWEEN 1 AND 4
     AND opened - 5 >= 5
    THEN TRUE
  END AS claimed_is_floor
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
