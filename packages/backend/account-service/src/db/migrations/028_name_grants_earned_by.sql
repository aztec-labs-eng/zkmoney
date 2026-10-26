-- The past-user nullifier an earned grant was minted for. A lost reply re-issues only the grant
-- its own proof earned: another proof's grant on the same name is not its to void.
ALTER TABLE name_grants ADD COLUMN IF NOT EXISTS earned_by BYTEA NULL;
