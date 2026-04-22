/**
 * Hard-cap for the L2 claim_private step. L2Claimer internally retries up to
 * 3 times with 5-min per-attempt timeouts and fee escalation. This outer
 * timeout is a safety net for the entire claim flow (including message wait).
 */
export declare const CLAIM_TIMEOUT_MS: number;
/** Maximum number of send attempts with fee escalation before giving up. */
export declare const MAX_CLAIM_ATTEMPTS = 3;
/** Per-attempt timeout for the claim_private send (5 minutes). */
export declare const PER_ATTEMPT_TIMEOUT_MS: number;
/** Minimum fee per gas — ensures we never submit with fee=0. */
export declare const MIN_FEE_FLOOR = 1n;
//# sourceMappingURL=constants.d.ts.map