-- v2 schema: App Attest–only sender-discovery.
-- See packages/backend/sender-discovery/PRIVACY_REFACTOR_PLAN_V2.md §5.
--
-- Additive migration: v1 tables (transfer_events, device_keys) stay live until
-- rollout completes per §10. A later migration drops v1.

BEGIN;

-- Device enrollment rows, one per (network, app_attest_key_id). Keys are
-- generated inside the iOS Secure Enclave via DCAppAttestService.generateKey
-- and attested via attestKey. See PRIVACY_REFACTOR_PLAN_V2.md §9.1.
CREATE TABLE device_keys_v2 (
  id                     SERIAL PRIMARY KEY,
  network                VARCHAR(10)  NOT NULL,
  app_attest_key_id      TEXT         NOT NULL,
  attested_public_key    BYTEA        NOT NULL, -- P-256 uncompressed (65 B) from leaf cert
  attestation_object     BYTEA        NOT NULL, -- full CBOR attestation (~5 KB), §11.1 retrofit hook
  environment            VARCHAR(16)  NOT NULL, -- 'prod' or 'sandbox' (Appendix B.1)
  counter_floor          BIGINT       NOT NULL DEFAULT 0, -- last-seen App Attest signCount
  attested_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at             TIMESTAMPTZ  NOT NULL, -- attested_at + 30 days, §7
  revoked_at             TIMESTAMPTZ  NULL,
  UNIQUE (network, app_attest_key_id)
);

-- Expiry scan index — used by the rotation-reminder / reporting paths on the
-- server side. Partial index skips already-revoked rows.
CREATE INDEX idx_device_keys_v2_expiry
  ON device_keys_v2 (expires_at)
  WHERE revoked_at IS NULL;

-- Transfer announcements. One row per App Attest assertion. Uniqueness is on
-- the (key, counter) pair — counters are monotonic per App Attest key so this
-- naturally deduplicates replays.
CREATE TABLE transfer_events_v2 (
  id                 SERIAL PRIMARY KEY,
  network            VARCHAR(10)  NOT NULL,
  app_attest_key_id  TEXT         NOT NULL,
  recipient_hash     VARCHAR(64)  NOT NULL,
  encrypted_sender   TEXT         NOT NULL,
  assertion          TEXT         NOT NULL, -- base64 CBOR; stored for audit + §11.1 retrofit
  counter            BIGINT       NOT NULL,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (network, app_attest_key_id, counter),
  FOREIGN KEY (network, app_attest_key_id)
    REFERENCES device_keys_v2 (network, app_attest_key_id)
);

-- Polling by receiver: cursor over ids, filtered by (network, recipientHash).
CREATE INDEX idx_transfer_events_v2_recipient
  ON transfer_events_v2 (network, recipient_hash, id);

-- Sliding-window rate-limit query (§8.2): counts rows for one key in last 30s/1h/1d.
CREATE INDEX idx_transfer_events_v2_ratelimit
  ON transfer_events_v2 (network, app_attest_key_id, created_at);

COMMIT;
