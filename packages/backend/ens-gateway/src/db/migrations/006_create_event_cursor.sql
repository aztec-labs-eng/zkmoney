-- 006_create_event_cursor.sql
--
-- Persistent forward-only block cursor for the WS Transfer listener.
-- One row per L1 chain. The listener advances last_seen_block after each
-- event handler completes successfully (at-least-once semantics — handler
-- idempotency lives in stealth_addresses.setFundingDetails and updateStatus).

BEGIN;

CREATE TABLE event_cursor (
  chain_id          TEXT        PRIMARY KEY,
  last_seen_block   BIGINT      NOT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
