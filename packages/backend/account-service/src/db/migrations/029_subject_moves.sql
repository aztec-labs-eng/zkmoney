-- A subject that carried its invite codes, referrals, entitlement and past-user claims to another
-- on a tag change (a new passkey is a new bootstrap key). A moved subject earns nothing more and
-- cannot move again.
CREATE TABLE IF NOT EXISTS subject_moves (
  subject    TEXT PRIMARY KEY,
  moved_to   TEXT NOT NULL,
  moved_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
