-- Send funnel + e2e timing (ULT-497). send_submitted is live (PR #852);
-- the step events and tx_terminal_state land with the mobile funnel work.

-- Confirm → mined duration, weekly p50/p90. Panel: Time series (unit s). LIVE today.
SELECT
  $__timeGroup(created_at, '1w') AS time,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0 AS p50_s,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0 AS p90_s
FROM events
WHERE $__timeFilter(created_at) AND event = 'send_submitted'
  AND platform LIKE '$platform' AND app_version LIKE '$app_version'
GROUP BY 1 ORDER BY 1;

-- Amount ranges. Panel: Bar chart. LIVE today.
SELECT payload->>'amount_bucket' AS bucket, count(*) AS sends
FROM events
WHERE $__timeFilter(created_at) AND event = 'send_submitted'
GROUP BY 1
ORDER BY array_position(ARRAY['<5','<10','<50','<100','<500','<1k','>=1k'], payload->>'amount_bucket');

-- Send step funnel (PLANNED — mobile events). Panel: Bar gauge.
WITH s AS (
  SELECT
    session_id,
    bool_or(event = 'send_opened')        AS s1,
    bool_or(event = 'recipient_selected') AS s2,
    bool_or(event = 'amount_entered')     AS s3,
    bool_or(event = 'send_confirmed')     AS s4,
    bool_or(event = 'send_submitted')     AS s5
  FROM events
  WHERE $__timeFilter(created_at)
    AND event IN ('send_opened','recipient_selected','amount_entered','send_confirmed','send_submitted')
  GROUP BY session_id
)
SELECT v.step, count(*) FILTER (WHERE v.hit) AS sessions
FROM s
CROSS JOIN LATERAL (VALUES
  ('1 send_opened', s1), ('2 recipient_selected', s2), ('3 amount_entered', s3),
  ('4 send_confirmed', s4), ('5 send_submitted', s5)
) AS v(step, hit)
GROUP BY v.step ORDER BY v.step;

-- Terminal outcome share (PLANNED — tx_terminal_state event from proving-progress race.ts).
-- States: mined-as-original | mined-as-replacement | already-mined-skip | cancelled-local
--         (pre-submit|post-submit) | both-failed | submit-error(reason).
-- Panel: Bar chart or Pie; ALERT when mined-as-original share < 95%.
SELECT payload->>'state' AS state, count(*) AS txs
FROM events
WHERE $__timeFilter(created_at) AND event = 'tx_terminal_state' AND payload->>'flow' = 'send'
GROUP BY 1 ORDER BY 2 DESC;

-- Payment requests, both sides measured independently (ULT-500 — PLANNED; no cross-user join).
SELECT v.step, count(*) FILTER (WHERE v.hit) AS sessions
FROM (
  SELECT session_id,
    bool_or(event = 'request_created') AS r1, bool_or(event = 'request_sent') AS r2,
    bool_or(event = 'request_opened') AS p1, bool_or(event = 'request_paid') AS p2
  FROM events
  WHERE $__timeFilter(created_at)
    AND event IN ('request_created','request_sent','request_opened','request_paid')
  GROUP BY session_id
) s
CROSS JOIN LATERAL (VALUES
  ('1 request_created', r1), ('2 request_sent', r2),
  ('3 request_opened', p1), ('4 request_paid', p2)
) AS v(step, hit)
GROUP BY v.step ORDER BY v.step;
