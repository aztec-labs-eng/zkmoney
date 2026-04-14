BEGIN;

-- Transfer events: sender announcements for note discovery
CREATE TABLE transfer_events (
  id              SERIAL PRIMARY KEY,
  network         VARCHAR(10) NOT NULL,
  sender_address  VARCHAR(66) NOT NULL,
  recipient_hash  VARCHAR(64) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Polling lookup: receiver fetches by network + recipient_hash, paginated by id
CREATE INDEX idx_transfer_events_recipient_id
  ON transfer_events (network, recipient_hash, id);

-- Dedup: one active announcement per sender-recipient pair per network
CREATE UNIQUE INDEX idx_transfer_events_sender_recipient
  ON transfer_events (network, sender_address, recipient_hash);

-- Device keys: enrolled via App Attest, used for Ed25519 transfer signing
CREATE TABLE device_keys (
  id                   SERIAL PRIMARY KEY,
  network              VARCHAR(10) NOT NULL,
  sender_address       VARCHAR(66) NOT NULL,
  app_attest_key_id    VARCHAR(128) NOT NULL,
  device_public_key    TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at           TIMESTAMPTZ NULL
);

CREATE INDEX idx_device_keys_sender ON device_keys (network, sender_address);
CREATE UNIQUE INDEX idx_device_keys_attest_key ON device_keys (network, app_attest_key_id);
CREATE UNIQUE INDEX idx_device_keys_sender_pubkey ON device_keys (network, sender_address, device_public_key);

COMMIT;
