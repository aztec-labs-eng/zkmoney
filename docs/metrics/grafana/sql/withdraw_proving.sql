-- Withdraw funnel + L1 finalization (ULT-503, PLANNED) and tx_timing (ULT-501, PR #833).

-- Withdraw funnel incl. WithdrawalPhase transitions. Panel: Bar gauge.
WITH s AS (
  SELECT
    session_id,
    bool_or(event = 'withdraw_opened')    AS s1,
    bool_or(event = 'amount_entered')     AS s2,
    bool_or(event = 'withdraw_confirmed') AS s3,
    bool_or(event = 'withdraw_submitted') AS s4,
    bool_or(event = 'withdrawal_phase' AND payload->>'phase' = 'l2_mined') AS s5,
    bool_or(event = 'withdrawal_phase' AND payload->>'phase' = 'done')     AS s6
  FROM events
  WHERE $__timeFilter(created_at)
  GROUP BY session_id
)
SELECT v.step, count(*) FILTER (WHERE v.hit) AS sessions
FROM s
CROSS JOIN LATERAL (VALUES
  ('1 withdraw_opened', s1), ('2 amount_entered', s2), ('3 withdraw_confirmed', s3),
  ('4 withdraw_submitted', s4), ('5 phase l2_mined', s5), ('6 phase done', s6)
) AS v(step, hit)
GROUP BY v.step ORDER BY v.step;

-- L1 finalization wait: prev_phase_ms carried on the 'done' transition (l2_mined → done span).
-- Panel: Bar chart histogram. The 'delayed' overlay is derived, never stored — compute the
-- share of withdrawals whose l2_mined → done span exceeded the threshold instead.
SELECT
  CASE
    WHEN m < 30  THEN '1 <30m'  WHEN m < 60  THEN '2 30-60m'
    WHEN m < 120 THEN '3 1-2h'  WHEN m < 240 THEN '4 2-4h'
    ELSE '5 >4h'
  END AS bucket,
  count(*) AS withdrawals
FROM (
  SELECT (payload->>'prev_phase_ms')::numeric / 60000 AS m
  FROM events
  WHERE $__timeFilter(created_at) AND event = 'withdrawal_phase' AND payload->>'phase' = 'done'
) x
GROUP BY 1 ORDER BY 1;

-- tx_timing: p50 phase breakdown by flow. Panel: Bar chart, horizontal, stacked, format=table.
-- Phases sum to total; mining is excluded by design. status='ok' only (incomplete = missing leg).
SELECT
  payload->>'flow' AS flow,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'sync_ms')::numeric)          AS sync_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'simulation_ms')::numeric)    AS simulation_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'enclave_ms')::numeric)       AS enclave_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'user_witgen_ms')::numeric)   AS user_witgen_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'kernel_witgen_ms')::numeric) AS kernel_witgen_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'proving_ms')::numeric)       AS proving_ms
FROM events
WHERE $__timeFilter(created_at) AND event = 'tx_timing' AND payload->>'status' = 'ok'
GROUP BY 1 ORDER BY 1;

-- Total duration p50/p90 by flow. Panel: Bar chart (two value fields).
SELECT
  payload->>'flow' AS flow,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'total_ms')::numeric) / 1000.0 AS p50_s,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY (payload->>'total_ms')::numeric) / 1000.0 AS p90_s
FROM events
WHERE $__timeFilter(created_at) AND event = 'tx_timing' AND payload->>'status' = 'ok'
GROUP BY 1 ORDER BY 1;

-- Notes-used vs total time. Panel: XY chart (x=notes_used, y=total_s).
SELECT
  (payload->>'notes_used')::int   AS notes_used,
  (payload->>'total_ms')::numeric / 1000.0 AS total_s
FROM events
WHERE $__timeFilter(created_at) AND event = 'tx_timing'
  AND payload->>'status' = 'ok' AND payload->>'notes_used' IS NOT NULL;

-- Sample status share. Panel: Stat / Pie.
SELECT payload->>'status' AS status, count(*) AS samples
FROM events
WHERE $__timeFilter(created_at) AND event = 'tx_timing'
GROUP BY 1 ORDER BY 2 DESC;
