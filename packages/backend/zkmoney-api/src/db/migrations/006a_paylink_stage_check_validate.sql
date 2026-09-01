-- Validates 006's NOT VALID stage CHECK. Separate file = separate transaction: the widen's
-- ACCESS EXCLUSIVE lock has committed, so this scan runs under SHARE UPDATE EXCLUSIVE and never
-- blocks inserts. Guarded: VALIDATE only while an unvalidated constraint exists.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'paylink_events_stage_check'
      AND conrelid = 'paylink_events'::regclass
      AND NOT convalidated
  ) THEN
    EXECUTE 'ALTER TABLE paylink_events VALIDATE CONSTRAINT paylink_events_stage_check';
  END IF;
END
$$;
