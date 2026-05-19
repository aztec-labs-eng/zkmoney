import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

/**
 * Single fee-resolution chain shared by every public method that ultimately
 * dispatches through `buildTeeOperation`. Used by:
 *
 *   - `PaylinkService.createPaylinkContract` (deposit; no submitContext)
 *   - `paylinkClaimSubmit.preparePaylinkClaimSubmit` (claim / refund; has submitContext)
 *   - `TokenService.sendToken` (transfer; no submitContext)
 *   - `TokenService.exitToL1Private` (withdraw; no submitContext)
 *
 * Resolution order (first defined value wins):
 *
 *   1. `options.sendOptions.fee.paymentMethod` — caller's explicit per-call
 *      override.
 *   2. `submitContextFeePaymentMethod` — router-prepared value (claim/refund
 *      path threads `submitContext.feePaymentMethod` here, derived from the
 *      caller's own `options` upstream).
 *   3. `wallet.getDefaultSendOptions(sender).fee.paymentMethod` — wallet
 *      default fallback.
 *
 * Returns `undefined` when all three are absent; downstream code tolerates
 * `undefined` and lets the wallet pick its own default at send time.
 *
 * **Documented behavior change (only for theoretical callers, none current):**
 * Pre-refactor TokenService code resolved fee via `getSendOptions(...) ?? wallet
 * default` and then read `sendOptions.fee?.paymentMethod`. The or-else was on
 * `sendOptions` as a whole, not on `fee.paymentMethod`. If a caller passed a
 * truthy `sendOptions` object without a `fee.paymentMethod` (e.g.
 * `sendOptions = { from }`), `paymentMethod` evaluated to `undefined` and the
 * wallet default was NOT consulted. After this refactor, that branch hits
 * step 3 and the wallet default applies. A package-wide structural grep
 * (xmtp-bot, web-bench, backend tests, sdk tests, front-core, mobile hooks)
 * confirmed no current caller exercises this branch.
 */
export async function resolveFeePaymentMethod(
  options: { sendOptions?: { fee?: { paymentMethod?: FeePaymentMethod } } } | undefined,
  submitContextFeePaymentMethod: FeePaymentMethod | undefined,
  wallet: ObsidionWallet,
  sender: AztecAddress,
): Promise<FeePaymentMethod | undefined> {
  const explicit = options?.sendOptions?.fee?.paymentMethod
  if (explicit) return explicit
  if (submitContextFeePaymentMethod) return submitContextFeePaymentMethod
  const defaultOpts = await wallet.getDefaultSendOptions(sender)
  return defaultOpts?.fee?.paymentMethod
}
