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
import type { Hex } from "viem";
/**
 * The L1→L2 message for this deposit has already been consumed (nullified)
 * by a prior successful claim.  The deposit is complete on both chains and
 * the job should be treated as succeeded, not retried.
 */
export declare class MessageAlreadyNullifiedError extends Error {
    /** The hex recipient-hash that identifies the deposit in the L2 bridge. */
    readonly recipientHash: Hex;
    readonly name = "MessageAlreadyNullifiedError";
    constructor(
    /** The hex recipient-hash that identifies the deposit in the L2 bridge. */
    recipientHash: Hex);
}
/**
 * The CREATE2 stealth-deposit contract is already deployed at the expected
 * address, which means a previous sweep attempt completed on-chain before the
 * relayer crashed.  Recovery: look up the historical DepositToAztec event and
 * proceed to the L2 claim.
 */
export declare class SweepAlreadyDeployedError extends Error {
    /** The deterministic CREATE2 address of the stealth-deposit contract. */
    readonly depositAddress: Hex;
    readonly name = "SweepAlreadyDeployedError";
    constructor(
    /** The deterministic CREATE2 address of the stealth-deposit contract. */
    depositAddress: Hex);
}
/**
 * The `claim_private` transaction was not included in a block within the
 * per-attempt deadline.  The caller should retry with an escalated fee.
 */
export declare class ClaimTimeoutError extends Error {
    /** 1-based attempt number that timed out. */
    readonly attempt: number;
    /** Deadline duration in milliseconds. */
    readonly timeoutMs: number;
    readonly name = "ClaimTimeoutError";
    constructor(
    /** 1-based attempt number that timed out. */
    attempt: number, 
    /** Deadline duration in milliseconds. */
    timeoutMs: number);
}
/**
 * The mempool already contains a competing transaction that produces the same
 * nullifier.  The caller should retry with a higher fee so this transaction
 * replaces the competing one.
 */
export declare class NullifierConflictError extends Error {
    /** 1-based attempt number on which the conflict was detected. */
    readonly attempt: number;
    readonly name = "NullifierConflictError";
    constructor(
    /** 1-based attempt number on which the conflict was detected. */
    attempt: number);
}
/**
 * Exact error substrings emitted by @aztec/aztec.js v4.1.0-rc.4.
 *
 * These are frozen as named constants so that a future SDK version bump that
 * changes the wording will cause the `classifyClaimError` tests to fail
 * visibly rather than silently breaking production recovery logic.
 */
export declare const AZTEC_ERROR_STRINGS: {
    readonly MESSAGE_ALREADY_NULLIFIED: "No non-nullified L1 to L2 message";
    readonly NULLIFIER_CONFLICT: "Nullifier conflict";
    readonly TIMED_OUT: "timed out";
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
export declare function classifyClaimError(error: unknown, attempt?: number, timeoutMs?: number): Error;
//# sourceMappingURL=errors.d.ts.map