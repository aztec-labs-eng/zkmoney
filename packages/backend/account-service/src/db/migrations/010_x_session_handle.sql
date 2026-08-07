-- The session's verified X handle (lowercased `username` from /2/users/me). /domain/sign refuses
-- to sign an x-session NameClaim whose nameHash is not this handle's — the tag a browser claims is
-- the handle X vouched for, never the client's input (DESIGN.md §3.5).
--
-- Sessions are ephemeral (900s TTL, never persisted client-side), so existing rows are dropped
-- rather than carried handle-less: a live user just signs in again.
DELETE FROM x_sessions;
ALTER TABLE x_sessions ADD COLUMN handle TEXT NOT NULL;
