-- Drawn names: grants the service mints for itself when a wallet asks for a random tag. `kind`
-- tells them from operator grants, since a drawn grant prices its name at the reduced schedule
-- outside the earned cap. `expires_at` bounds an unspent draw: past it the grant cannot bind, and
-- the retention sweep deletes it so the name frees for another draw.
ALTER TABLE name_grants
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'operator',
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS name_grants_unspent_draw_idx ON name_grants (expires_at) WHERE kind = 'drawn' AND used_at IS NULL;
-- A drawn name's terms row. Left out of the reduced cap, which bounds earned tags and tickets only.
ALTER TABLE terms_grants ADD COLUMN IF NOT EXISTS drawn BOOLEAN NOT NULL DEFAULT FALSE;
