-- SIPA deposit funnel + resolve timing (ULT-502 events, PR #835).
-- Panel: Bar gauge (horizontal, gradient), format=table, values=true.
-- $__timeFilter / $platform / $app_version are Grafana macros/variables.

-- Deposit funnel (session-scoped, presence-based — UI ordering guarantees step order).
WITH s AS (
  SELECT
    session_id,
    bool_or(event = 'deposit_sheet_opened')       AS s1,
    bool_or(event = 'address_resolve_started')    AS s2,
    bool_or(event = 'address_resolve_succeeded')  AS s3,
    bool_or(event = 'address_published')          AS s4,
    bool_or(event = 'deposit_funded')             AS s5,
    bool_or(event = 'deposit_swept')              AS s6
  FROM events
  WHERE $__timeFilter(created_at)
    AND platform LIKE '$platform' AND app_version LIKE '$app_version'
    AND event IN ('deposit_sheet_opened','address_resolve_started','address_resolve_succeeded',
                  'address_published','deposit_funded','deposit_swept')
  GROUP BY session_id
)
SELECT v.step, count(*) FILTER (WHERE v.hit) AS sessions
FROM s
CROSS JOIN LATERAL (VALUES
  ('1 deposit_sheet_opened', s1), ('2 address_resolve_started', s2),
  ('3 address_resolve_succeeded', s3), ('4 address_published', s4),
  ('5 deposit_funded', s5), ('6 deposit_swept', s6)
) AS v(step, hit)
GROUP BY v.step ORDER BY v.step;

-- Fresh-resolve duration histogram (cached=false → the ZK resolution proof ran).
-- Panel: Bar chart (vertical).
SELECT
  CASE
    WHEN d < 10  THEN '1 <10s'  WHEN d < 20 THEN '2 10-20s'
    WHEN d < 30  THEN '3 20-30s' WHEN d < 40 THEN '4 30-40s'
    WHEN d < 60  THEN '5 40-60s' ELSE '6 >60s'
  END AS bucket,
  count(*) AS resolves
FROM (
  SELECT (payload->>'duration_ms')::numeric / 1000 AS d
  FROM events
  WHERE $__timeFilter(created_at) AND event = 'address_resolve_succeeded'
    AND payload->>'cached' = 'false'
) x
GROUP BY 1 ORDER BY 1;

-- Pre-warm hit rate (cached resolves skip the proof entirely). Panel: Stat / Gauge, unit percent.
SELECT 100.0 * count(*) FILTER (WHERE payload->>'cached' = 'true') / NULLIF(count(*), 0) AS prewarm_pct
FROM events
WHERE $__timeFilter(created_at) AND event = 'address_resolve_succeeded';

-- Resolve p50/p90 weekly (fresh only). Panel: Time series.
SELECT
  $__timeGroup(created_at, '1w') AS time,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0 AS p50_s,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0 AS p90_s
FROM events
WHERE $__timeFilter(created_at) AND event = 'address_resolve_succeeded' AND payload->>'cached' = 'false'
GROUP BY 1 ORDER BY 1;

-- Sweep duration (discovery → balance-visible). Panel: Time series.
SELECT
  $__timeGroup(created_at, '1w') AS time,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0 AS p50_s
FROM events
WHERE $__timeFilter(created_at) AND event = 'deposit_swept'
GROUP BY 1 ORDER BY 1;

-- Funding channel breakdown (ULT-354 — lands when deposit_funded carries wallet_provider).
-- Self-initiated only; third-party deposits have NO sender identity: track that share as a metric.
SELECT COALESCE(payload->>'wallet_provider', 'third-party (no sender)') AS channel, count(*) AS deposits
FROM events
WHERE $__timeFilter(created_at) AND event = 'deposit_funded'
GROUP BY 1 ORDER BY 2 DESC;

-- Time-to-first-funding (ULT-354) — REQUIRES a stable anonymous install id (see README).
-- Median hours from first-seen to first deposit_swept, weekly by first-seen week.
WITH firsts AS (
  SELECT
    session_id AS anon_id,  -- swap for payload->>'install_id' once mobile ships it
    min(created_at) AS first_seen,
    min(created_at) FILTER (WHERE event = 'deposit_swept') AS first_funded
  FROM events
  GROUP BY 1
)
SELECT
  date_trunc('week', first_seen) AS time,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (first_funded - first_seen)) / 3600) AS median_ttff_h
FROM firsts
WHERE first_funded IS NOT NULL AND $__timeFilter(first_seen)
GROUP BY 1 ORDER BY 1;
