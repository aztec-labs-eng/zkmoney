-- Durable record of which names have been granted a free-registration fee waiver
-- (registration-fee.md Campaign: "first Y names free"). One row per name_hash makes a repeat
-- request for an already-granted name idempotent, and count(*) against this table is the running
-- total ACCOUNT_FREE_WAIVER_MAX caps. The grant follows the NAME, not whichever key_id originally
-- reserved it — a lapsed reservation can hand the name to a different owner before registration
-- completes, and the free slot should follow.
CREATE TABLE IF NOT EXISTS waiver_grants (
  name_hash  BYTEA       PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
