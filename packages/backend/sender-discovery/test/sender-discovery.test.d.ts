/**
 * Sender Discovery Integration Tests
 *
 * Full HTTP flow with App Attest disabled (test mode):
 *   1. Register a device key (POST /register with senderHash, skips App Attest)
 *   2. Announce a transfer (POST /transfer with senderHash + encryptedSender)
 *   3. Poll for transfers (GET /transfers/:recipientHash, cursor-based)
 *   4. Verify auth enforcement (wrong key, revoked key, wrong sender)
 *   5. Verify idempotency and cursor semantics
 *
 * Requires a running Postgres on port 5434 (docker compose up -d).
 */
export {};
//# sourceMappingURL=sender-discovery.test.d.ts.map