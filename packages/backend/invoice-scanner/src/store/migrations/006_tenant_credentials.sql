-- The request credential: one Ed25519 public key per tenant, registered by an operator. Every gated
-- request carries a signature under it over the endpoint's preimage (src/auth/TenantKeyVerifier.ts).
-- NULL means no caller can pass the gate outside test mode.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS credential_public_key TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS credential_registered_at TIMESTAMPTZ;

-- Replay bound. A credential names a nonce and an issue time; the nonce is spent here once, inside
-- the time window, and expired rows are pruned on the next spend.
CREATE TABLE IF NOT EXISTS tenant_credential_nonces (
  tenant_id  TEXT        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  nonce      TEXT        NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, nonce)
);

CREATE INDEX IF NOT EXISTS tenant_credential_nonces_expires_idx
  ON tenant_credential_nonces (expires_at);
