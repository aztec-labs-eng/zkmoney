-- The session's verified X handle (lowercased `username` from /2/users/me). /domain/sign refuses
-- to sign an x-session NameClaim whose nameHash is not this handle's — the tag a browser claims is
-- the handle X vouched for, never the client's input (DESIGN.md §3.5).
--
-- Sessions are ephemeral (900s TTL, never persisted client-side), so pre-handle rows are dropped
-- rather than carried handle-less: a live user just signs in again. The DELETE is guarded on the
-- column's absence (migrate.ts re-applies every file on every run): a bare DELETE + ALTER would be
-- re-run-safe only because the failing ALTER rolls the DELETE back, and adding IF NOT EXISTS to
-- the ALTER would silently turn every later migrate run into a full session wipe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'x_sessions' AND column_name = 'handle'
  ) THEN
    DELETE FROM x_sessions;
    ALTER TABLE x_sessions ADD COLUMN handle TEXT NOT NULL;
  END IF;
END
$$;
