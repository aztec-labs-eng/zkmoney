/**
 * Typed error raised by `ObsidionWallet.getDefaultSendOptions` and
 * `ClientFeeService.getFeePaymentMethod` when sponsor-zk fee payment cannot
 * be served.
 *
 * Mobile callers should dispatch on `reason`:
 *
 *   - `"feeService-not-configured"` — lifecycle: the wallet's `feeService` is
 *     null, OR `ClientFeeService` has no `sponsorZkProvider` set, OR the
 *     required FPC contract address is missing in `ContractService`. Not
 *     user-recoverable in the moment; usually a boot-order or deployment gap.
 *   - `"sponsor-zk-unavailable"` — the configured provider declined (returned
 *     null) or errored. Often recoverable by prompting App Attest re-enrollment
 *     or retrying after the daily cap resets.
 *
 * Cause preservation:
 *   - When the underlying provider's `createPaymentMethod` throws, the
 *     original error is preserved as `cause`.
 *   - When the provider catches its own internal error and returns `null`
 *     (today's `SponsorZkFeeProvider` shape), no cause is carried — the
 *     provider deliberately swallowed the underlying error. Widening this
 *     would require modifying `SponsorZkFeeProvider` in
 *     `packages/mobile/wallet-mobile/`, which is out of scope (see R6 of the
 *     fix plan).
 */
export type FeeUnavailableReason = "feeService-not-configured" | "sponsor-zk-unavailable"

export class FeeUnavailableError extends Error {
  readonly reason: FeeUnavailableReason

  constructor(reason: FeeUnavailableReason, options?: { cause?: unknown; message?: string }) {
    const baseMessage =
      reason === "feeService-not-configured"
        ? "Fee payment unavailable: sponsor-zk fee service is not configured (boot-order or deployment gap). Pass an explicit sendOptions.fee.paymentMethod, or wait for FeeService setup to complete."
        : "Fee payment unavailable: sponsor-zk provider declined to produce a payment method (App Attest not enrolled, daily cap reached, or transient failure). Pass an explicit sendOptions.fee.paymentMethod, or prompt the user to re-enroll."

    super(options?.message ?? baseMessage, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = "FeeUnavailableError"
    this.reason = reason

    // Preserve prototype chain for `instanceof` after transpilation.
    Object.setPrototypeOf(this, FeeUnavailableError.prototype)
  }
}
