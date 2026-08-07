-- Reliability + retention.

-- Failures by closed FailureCode, then drill by action. Panel: Bar chart. LIVE today.
SELECT payload->>'code' AS code, count(*) AS failures
FROM events
WHERE $__timeFilter(created_at) AND event = 'action_failed'
GROUP BY 1 ORDER BY 2 DESC;

SELECT payload->>'action' AS action, payload->>'code' AS code, count(*) AS failures
FROM events
WHERE $__timeFilter(created_at) AND event = 'action_failed'
GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20;

-- PXE boot success. Panel: Stat, thresholds red < 98 (ALERT rule in README). LIVE today.
SELECT 100.0 * count(*) FILTER (WHERE event = 'pxe_boot_completed') / NULLIF(count(*), 0) AS boot_success_pct
FROM events
WHERE $__timeFilter(created_at) AND event IN ('pxe_boot_completed', 'pxe_boot_failed');

-- Weekly cohort retention. REQUIRES a stable anonymous install id — web session_id is
-- per-tab and will read as 100% churn; scope to mobile until web carries an install id.
-- Cohort = week of onboarding_completed; return = any payment event in week N.
-- Panel: Table with cell "Color background" by value (retention matrix), or Bar chart per cohort.
WITH ids AS (
  SELECT session_id AS anon_id, created_at, event  -- swap session_id for payload->>'install_id'
  FROM events
),
cohort AS (
  SELECT anon_id, date_trunc('week', min(created_at)) AS cohort_week
  FROM ids WHERE event = 'onboarding_completed'
  GROUP BY 1
),
activity AS (
  SELECT DISTINCT c.cohort_week, c.anon_id,
    floor(extract(epoch FROM (i.created_at - c.cohort_week)) / 604800)::int AS week_n
  FROM cohort c
  JOIN ids i USING (anon_id)
  WHERE i.event IN ('send_submitted', 'paylink_create_opened', 'claim_succeeded', 'request_paid')
    AND i.created_at >= c.cohort_week
)
SELECT
  to_char(c.cohort_week, 'Mon DD') AS cohort,
  count(DISTINCT c.anon_id) AS size,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 1) / count(DISTINCT c.anon_id)) AS w1,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 2) / count(DISTINCT c.anon_id)) AS w2,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 3) / count(DISTINCT c.anon_id)) AS w3,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 4) / count(DISTINCT c.anon_id)) AS w4_month1,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 5) / count(DISTINCT c.anon_id)) AS w5,
  round(100.0 * count(DISTINCT a.anon_id) FILTER (WHERE a.week_n = 6) / count(DISTINCT c.anon_id)) AS w6
FROM cohort c
LEFT JOIN activity a ON a.cohort_week = c.cohort_week AND a.anon_id = c.anon_id
WHERE $__timeFilter(c.cohort_week)
GROUP BY c.cohort_week
ORDER BY c.cohort_week;

-- Repeat payment rate: users with a 2nd payment within 30 days of their first.
WITH pays AS (
  SELECT session_id AS anon_id, created_at,
    row_number() OVER (PARTITION BY session_id ORDER BY created_at) AS n
  FROM events WHERE event = 'send_submitted'
)
SELECT
  date_trunc('week', f.created_at) AS time,
  100.0 * count(DISTINCT s.anon_id) / NULLIF(count(DISTINCT f.anon_id), 0) AS repeat_pct
FROM pays f
LEFT JOIN pays s ON s.anon_id = f.anon_id AND s.n = 2 AND s.created_at <= f.created_at + interval '30 days'
WHERE f.n = 1 AND $__timeFilter(f.created_at)
GROUP BY 1 ORDER BY 1;
