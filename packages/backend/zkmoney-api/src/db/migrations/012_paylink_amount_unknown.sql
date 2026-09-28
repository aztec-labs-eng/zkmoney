-- Adds the `unknown` amount bucket (an event whose amount the client could not read: every
-- link_opened, a claim whose note read failed, a refund without its create row) to the closed set,
-- mirroring the route's zod enum. Same guarded drop-and-recreate as 006: Postgres auto-named the
-- inline CHECK from 003 `paylink_events_amount_bucket_check`, and NOT VALID keeps the swap instant;
-- the next file validates existing rows under a weaker lock.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'paylink_events_amount_bucket_check'
      AND conrelid = 'paylink_events'::regclass
      AND pg_get_constraintdef(oid) LIKE '%unknown%'
  ) THEN
    ALTER TABLE paylink_events DROP CONSTRAINT IF EXISTS paylink_events_amount_bucket_check;
    ALTER TABLE paylink_events ADD CONSTRAINT paylink_events_amount_bucket_check
      CHECK (amount_bucket IN ('<5', '<10', '<50', '<100', '<500', '<1k', '>=1k', 'unknown')) NOT VALID;
  END IF;
END
$$;
