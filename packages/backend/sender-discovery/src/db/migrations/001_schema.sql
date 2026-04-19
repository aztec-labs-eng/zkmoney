-- Sender-discovery schema — App Attest–only.
-- See README for the full protocol.

BEGIN;

-- Device enrollments. One row per (network, app_attest_key_id). Keys are
-- generated inside the iOS Secure Enclave via DCAppAttestService.generateKey
-- and attested via attestKey.
CREATE TABLE device_keys (
  id                     SERIAL PRIMARY KEY,
  network                VARCHAR(10)  NOT NULL,
  app_attest_key_id      TEXT         NOT NULL,
  attested_public_key    BYTEA        NOT NULL, -- P-256 uncompressed (65 B) from leaf cert
  attestation_object     BYTEA        NOT NULL, -- full CBOR attestation (~5 KB)
  environment            VARCHAR(16)  NOT NULL, -- 'prod' or 'sandbox' (see App Attest env)
  counter_floor          BIGINT       NOT NULL DEFAULT 0, -- last-seen signCount
  attested_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at             TIMESTAMPTZ  NOT NULL, -- attested_at + 30 days
  revoked_at             TIMESTAMPTZ  NULL,
  UNIQUE (network, app_attest_key_id)
);

-- Expiry scan index — used by the rotation / reporting paths on the server.
-- Partial index skips already-revoked rows.
CREATE INDEX idx_device_keys_expiry
  ON device_keys (expires_at)
  WHERE revoked_at IS NULL;

-- Transfer announcements. One row per App Attest assertion. Uniqueness on
-- (key, counter) — App Attest counters are monotonic per key so this
-- naturally deduplicates replays.
CREATE TABLE transfer_events (
  id                 SERIAL PRIMARY KEY,
  network            VARCHAR(10)  NOT NULL,
  app_attest_key_id  TEXT         NOT NULL,
  recipient_hash     VARCHAR(64)  NOT NULL,
  encrypted_sender   TEXT         NOT NULL,
  assertion          TEXT         NOT NULL, -- base64 CBOR; stored for audit + future retrofit
  counter            BIGINT       NOT NULL,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (network, app_attest_key_id, counter),
  FOREIGN KEY (network, app_attest_key_id)
    REFERENCES device_keys (network, app_attest_key_id)
);

-- Polling by receiver: cursor over ids, filtered by (network, recipient_hash).
CREATE INDEX idx_transfer_events_recipient
  ON transfer_events (network, recipient_hash, id);

-- Per-key sliding-window rate-limit query: counts rows for one key in the
-- last 30s / 1h / 1d.
CREATE INDEX idx_transfer_events_ratelimit
  ON transfer_events (network, app_attest_key_id, created_at);

COMMIT;
