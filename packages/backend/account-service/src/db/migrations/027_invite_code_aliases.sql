-- A person keeps every code the campaign gave them, since each was shared: the canonical one is
-- what new links show, the rest answer as aliases. One canonical code per subject.
ALTER TABLE invite_codes ADD COLUMN IF NOT EXISTS canonical BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE invite_codes DROP CONSTRAINT IF EXISTS invite_codes_subject_key;
CREATE UNIQUE INDEX IF NOT EXISTS invite_codes_canonical_idx ON invite_codes (subject) WHERE canonical;
