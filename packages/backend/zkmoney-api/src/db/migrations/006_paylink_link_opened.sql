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
