-- Device tokens of iOS installs that asked to be woken to check for payments. One row per install,
-- keyed by its App Attest key. No account, IP or time.
-- Revisions never repeat, so a sender's stale revision cannot match a token registered again.
CREATE SEQUENCE IF NOT EXISTS push_devices_revision_seq;

CREATE TABLE IF NOT EXISTS push_devices (
  token          text PRIMARY KEY,
  revision       bigint NOT NULL DEFAULT nextval('push_devices_revision_seq'),
  environment    text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  attest_key_id  text NOT NULL UNIQUE,
  attest_key     bytea NOT NULL,
  attest_counter bigint NOT NULL
);
