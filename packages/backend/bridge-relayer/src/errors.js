/**
 * Domain error classes for bridge-relayer recovery paths.
 *
 * Each class captures the context needed at the catch site so callers
 * can branch on `instanceof` rather than inspecting raw error strings.
 *
 * `classifyClaimError` is the single location where Aztec SDK error
 * strings are matched — import it wherever a claim-side error needs to
 * be categorised, then switch on the returned type with `instanceof`.
 */
// ─── Error classes ──────────────────────────────────────────────────────────
/**
 * The L1→L2 message for this deposit has already been consumed (nullified)
 * by a prior successful claim.  The deposit is complete on both chains and
 * the job should be treated as succeeded, not retried.
 */
export class MessageAlreadyNullifiedError extends Error {
    recipientHash;
    name = "MessageAlreadyNullifiedError";
    constructor(
    /** The hex recipient-hash that identifies the deposit in the L2 bridge. */
    recipientHash) {
        super(`L1→L2 message for recipientHash ${recipientHash} has already been nullified`);
        this.recipientHash = recipientHash;
        this.name = "MessageAlreadyNullifiedError";
    }
}
/**
 * The CREATE2 stealth-deposit contract is already deployed at the expected
 * address, which means a previous sweep attempt completed on-chain before the
 * relayer crashed.  Recovery: look up the historical DepositToAztec event and
 * proceed to the L2 claim.
 */
export class SweepAlreadyDeployedError extends Error {
    depositAddress;
    name = "SweepAlreadyDeployedError";
    constructor(
    /** The deterministic CREATE2 address of the stealth-deposit contract. */
    depositAddress) {
        super(`Stealth-deposit contract already deployed at ${depositAddress}`);
        this.depositAddress = depositAddress;
        this.name = "SweepAlreadyDeployedError";
    }
}
/**
 * The `claim_private` transaction was not included in a block within the
 * per-attempt deadline.  The caller should retry with an escalated fee.
 */
export class ClaimTimeoutError extends Error {
    attempt;
    timeoutMs;
    name = "ClaimTimeoutError";
    constructor(
    /** 1-based attempt number that timed out. */
    attempt, 
    /** Deadline duration in milliseconds. */
    timeoutMs) {
        super(`claim_private attempt ${attempt} timed out after ${timeoutMs}ms`);
        this.attempt = attempt;
        this.timeoutMs = timeoutMs;
        this.name = "ClaimTimeoutError";
    }
}
/**
 * The mempool already contains a competing transaction that produces the same
 * nullifier.  The caller should retry with a higher fee so this transaction
 * replaces the competing one.
 */
export class NullifierConflictError extends Error {
    attempt;
    name = "NullifierConflictError";
    constructor(
    /** 1-based attempt number on which the conflict was detected. */
    attempt) {
        super(`Nullifier conflict detected on claim attempt ${attempt}`);
        this.attempt = attempt;
        this.name = "NullifierConflictError";
    }
}
// ─── Classifier ─────────────────────────────────────────────────────────────
/**
 * Exact error substrings emitted by @aztec/aztec.js v4.1.0-rc.4.
 *
 * These are frozen as named constants so that a future SDK version bump that
 * changes the wording will cause the `classifyClaimError` tests to fail
 * visibly rather than silently breaking production recovery logic.
 */
export const AZTEC_ERROR_STRINGS = {
    MESSAGE_ALREADY_NULLIFIED: "No non-nullified L1 to L2 message",
    NULLIFIER_CONFLICT: "Nullifier conflict",
    TIMED_OUT: "timed out",
};
/**
 * Inspect an error thrown during a `claim_private` call and return the
 * matching domain error, or the original error if the message is not
 * recognised.
 *
 * This is the **single location** in the codebase where raw Aztec SDK error
 * strings are matched.  All other code should call this helper and then
 * branch on `instanceof`.
 *
 * @param error   The caught value (may be anything).
 * @param attempt The 1-based attempt number, forwarded to errors that track it.
 * @param timeoutMs Per-attempt timeout in milliseconds, forwarded to `ClaimTimeoutError`.
 */
export function classifyClaimError(error, attempt = 1, timeoutMs = 0) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(AZTEC_ERROR_STRINGS.MESSAGE_ALREADY_NULLIFIED)) {
        // recipientHash not available at classify time — callers that need it
        // should construct MessageAlreadyNullifiedError directly after checking
        // instanceof.  Pass an empty placeholder so the error is still typed.
        return new MessageAlreadyNullifiedError("0x");
    }
    if (message.includes(AZTEC_ERROR_STRINGS.NULLIFIER_CONFLICT)) {
        return new NullifierConflictError(attempt);
    }
    if (message.includes(AZTEC_ERROR_STRINGS.TIMED_OUT)) {
        return new ClaimTimeoutError(attempt, timeoutMs);
    }
    return error instanceof Error ? error : new Error(message);
}
//# sourceMappingURL=errors.js.map