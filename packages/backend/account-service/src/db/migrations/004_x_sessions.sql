-- X-session credentials: the browser path, where App Attest does not exist.
--
-- A session binds a client-held P-256 key to an X account for a short window. Two columns carry
-- the security properties:
--
--   subject  — derived from the X user id (`x_` || base64url(sha256(id))), NOT from the session, so
--              the signup quota and the sponsorship ledger survive session rotation. Minting a
--              fresh session must never buy fresh quota; that is the whole Sybil argument for X.
--              The raw X user id is deliberately not stored — the hash is all any gate needs.
--   counter  — per-session replay counter, CAS-advanced exactly like the App-Attest signCount.
--              Per-session is sound: a signature is only valid against its own session's key, so a
--              new session cannot replay an old one's signatures.
CREATE TABLE IF NOT EXISTS x_sessions (
  session_id  TEXT PRIMARY KEY,
  subject     TEXT NOT NULL,
  public_key  JSONB NOT NULL,
  counter     BIGINT NOT NULL DEFAULT 0,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Quota lookups and operational "which sessions does this account hold" both key on subject.
CREATE INDEX IF NOT EXISTS x_sessions_subject_idx ON x_sessions (subject);
-- Expiry sweeps.
CREATE INDEX IF NOT EXISTS x_sessions_expires_at_idx ON x_sessions (expires_at);

-- Pending OAuth PKCE handshakes. The verifier stays server-side: account-service is a confidential
-- client, so a client-held verifier would buy nothing and leak into browser history.
CREATE TABLE IF NOT EXISTS x_oauth_handshakes (
  state         TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS x_oauth_handshakes_expires_at_idx ON x_oauth_handshakes (expires_at);
