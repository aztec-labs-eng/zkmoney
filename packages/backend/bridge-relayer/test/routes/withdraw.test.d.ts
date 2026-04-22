/**
 * Integration tests for the /withdraw router (src/routes/withdraw.ts).
 *
 * Mounts createWithdrawRouter in a minimal Express app (validation.test.ts
 * pattern) and fires requests via supertest. Focuses on the idempotency
 * contract added in commit d4b5743c:
 *
 *   - pre-insert dedup via store.findActiveWithdrawJob
 *   - PG 23505 unique-violation race recovery (migration 002)
 *   - no double-enqueue on error paths
 *
 * Zod schema coverage already lives in validation.test.ts — we only check
 * that the router wires validateRequest(withdrawRequestSchema) in front of
 * the handler.
 */
export {};
//# sourceMappingURL=withdraw.test.d.ts.map