-- The subject whose entitlement priced a reduced row with no ticket. An entitlement prices one name
-- at a time: the partial unique index keeps one live earned row per subject, and that row frees as
-- a ticket's does, once its claim lapsed, its terms went unspent on chain and its hold passed.
-- Rows from before this migration keep NULL.
ALTER TABLE terms_grants
  ADD COLUMN IF NOT EXISTS earned_by TEXT NULL,
  ADD CONSTRAINT terms_grants_earned_deadline_chk
    CHECK (earned_by IS NULL OR last_deadline IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS terms_grants_live_earner_idx
  ON terms_grants (earned_by)
  WHERE earned_by IS NOT NULL AND retired_at IS NULL;
