/**
 * Typed classification of a deposit-exit proof-build failure. Callers dispatch on `reason`:
 *
 *   - `"already-claimed"` — positive on-chain evidence the deposit was claimed on L2: the frozen
 *     avenue's claim-nullifier non-inclusion witness failed (the nullifier is in the frozen tree).
 *     Benign; the deposit unit is dropped.
 *   - `"transient"` — anything else (RPC, witness construction, enclave, precondition). Fails the
 *     run for retry; never a drop signal.
 *
 * The message is a fixed sanitized string — the raw underlying error lives only on `cause`.
 */
export type DepositExitReason = "already-claimed" | "transient"

const MESSAGES: Record<DepositExitReason, string> = {
  "already-claimed":
    "Deposit exit unavailable: the claim nullifier is already in the frozen tree — the deposit was claimed on L2.",
  "transient": "Deposit exit failed before L1 submission (proof build error). Safe to retry.",
}

// Benign-class messages differ across oxide pins; both mean the claim-nullifier non-inclusion miss.
const ALREADY_CLAIMED_PATTERNS = [/low-nullifier witness/, /nullifier non-inclusion/]

export class DepositExitError extends Error {
  readonly reason: DepositExitReason

  constructor(reason: DepositExitReason, options?: { cause?: unknown }) {
    super(MESSAGES[reason], options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "DepositExitError"
    this.reason = reason

    // Preserve prototype chain for `instanceof` after transpilation.
    Object.setPrototypeOf(this, DepositExitError.prototype)
  }

  /**
   * Classify a raw proof-build failure, preserving it as `cause`. Idempotent on an already-typed
   * error. FROZEN-avenue only: the benign patterns come from its claim-nullifier witness step,
   * which the unprocessed circuit lacks — unprocessed-leg catches must map to "transient" directly.
   */
  static classify(err: unknown): DepositExitError {
    if (err instanceof DepositExitError) return err
    const message = String((err as Error)?.message ?? err)
    const reason = ALREADY_CLAIMED_PATTERNS.some((re) => re.test(message))
      ? "already-claimed"
      : "transient"
    return new DepositExitError(reason, { cause: err })
  }
}
