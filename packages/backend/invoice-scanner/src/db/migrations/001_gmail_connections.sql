-- One Gmail connection per tenant: the encrypted refresh token and what it was granted.
--
-- refresh_token_enc is AES-256-GCM ciphertext (src/auth/tokenCrypto.ts) with the tenant as AAD, so
-- a row copied into another tenant fails to open. Access tokens are never stored; they are cached
-- in process and expire in an hour.
--
-- A revoked connection keeps its row with a NULL credential: an operator still needs to see which
-- mailbox was connected and why it stopped.
CREATE TABLE IF NOT EXISTS gmail_connections (
  tenant             TEXT PRIMARY KEY,
  mailbox            TEXT NOT NULL,
  scopes             TEXT[] NOT NULL,
  refresh_token_enc  TEXT,
  connected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at         TIMESTAMPTZ,
  revoked_reason     TEXT
);
