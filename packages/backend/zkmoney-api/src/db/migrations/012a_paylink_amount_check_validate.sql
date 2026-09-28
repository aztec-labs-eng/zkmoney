-- Validates 012's NOT VALID amount CHECK in its own transaction, under SHARE UPDATE EXCLUSIVE, so
-- the scan never blocks inserts. Guarded: VALIDATE only while an unvalidated constraint exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'paylink_events_amount_bucket_check'
      AND conrelid = 'paylink_events'::regclass
      AND NOT convalidated
  ) THEN
    EXECUTE 'ALTER TABLE paylink_events VALIDATE CONSTRAINT paylink_events_amount_bucket_check';
  END IF;
END
$$;
