-- The session's name binding: HMAC(pepper, "x-session:bound-name" ‖ NUL ‖ nameHashBytes) over the
-- verified handle's wire nameHash. /domain/sign hashes the incoming nameHash the same way and
-- refuses a mismatch — the tag a browser claims is the handle X vouched for, never the client's
-- input. A digest rather than the handle or its raw nameHash: this table is why
-- migration 004 hashed the X user id, and a raw namehash over an enumerable handle space is
-- dictionary-reversible.
--
-- Sessions are ephemeral (900s TTL, never persisted client-side), so pre-binding rows are dropped
-- rather than carried unbound: a live user just signs in again. The DELETE is guarded on the
-- column's absence (migrate.ts re-applies every file on every run): a bare DELETE + ALTER would be
-- re-run-safe only because the failing ALTER rolls the DELETE back, and adding IF NOT EXISTS to
-- the ALTER would silently turn every later migrate run into a full session wipe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'x_sessions' AND column_name = 'bound_name'
  ) THEN
    DELETE FROM x_sessions;
    ALTER TABLE x_sessions ADD COLUMN bound_name BYTEA NOT NULL;
  END IF;
END
$$;
