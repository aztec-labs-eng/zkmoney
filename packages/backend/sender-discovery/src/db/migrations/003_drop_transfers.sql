BEGIN;

-- Unit 9 of the XMTP migration: remove the sender-discovery
-- fund-announcement path. XMTP DMs (via `packages/backend/xmtp-registry/`
-- + client-side `XmtpClientManager.sendTransfer`) are now the sole transport
-- for tag-to-tag fund notifications, so the polling-based announcement
-- table is dead code.

DROP TABLE IF EXISTS transfer_events;

-- `device_keys` is intentionally kept. It's still used by the
-- POST /register endpoint in case any future path wants to bind an
-- Ed25519 device key to an App Attest attestation.

COMMIT;
