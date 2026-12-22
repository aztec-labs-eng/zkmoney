import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"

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
