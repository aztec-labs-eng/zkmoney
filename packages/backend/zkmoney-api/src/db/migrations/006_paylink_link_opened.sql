-- Adds the `link_opened` stage (claim-funnel top: any /link mount by a link holder) to the
-- schema-level closed set, mirroring the route's zod enum. Postgres auto-named the inline CHECK
-- from 003 `paylink_events_stage_check`; drop-and-recreate is the only way to widen it — guarded
-- so a re-run is a true no-op (the runner replays every file on every migrate). NOT VALID keeps
-- the swap instant (new rows are checked immediately, no scan under the ACCESS EXCLUSIVE lock);
-- the next migration file validates existing rows in its own transaction under a weaker lock.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'paylink_events_stage_check'
      AND conrelid = 'paylink_events'::regclass
      AND pg_get_constraintdef(oid) LIKE '%link_opened%'
  ) THEN
    ALTER TABLE paylink_events DROP CONSTRAINT IF EXISTS paylink_events_stage_check;
    ALTER TABLE paylink_events ADD CONSTRAINT paylink_events_stage_check
      CHECK (stage IN ('created', 'link_opened', 'claimed', 'refunded')) NOT VALID;
  END IF;
END
$$;

-- link_opened is excluded from the generic funnel view: exact per-stage cells beside exact
-- claimed cells would let the reporting role subtract a sub-k complement (6 opens next to 5
-- claims exposes the one non-claimer). Open→claim conversion gets its own view with joint
-- suppression instead. This re-replaces 004's definition on every replay; 004 runs first, so the
-- filtered definition always wins. CREATE OR REPLACE preserves 004's reporting grant.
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
