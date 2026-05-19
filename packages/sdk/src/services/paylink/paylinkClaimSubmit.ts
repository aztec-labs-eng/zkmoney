import { Account } from "@aztec/aztec.js/account"
import { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { submit } from "@oxide/oxide-client/l2_operations.js"
import { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type { MethodOptions } from "../ServiceBase.js"
import type { ClaimSubmitContext } from "./types.js"
import { makePaylinkSpendMetadataResolver } from "./paylinkSpendMetadata.js"

/**
 * Shared submit path for every paylink leaf claim service. Wraps oxide's
 * `submit({operations: [{kind: "outerCall", ...}]})` so the inner
 * `transfer(paylink -> claimer, amount)` triggered by the noir
 * `execute_claim` ships with the TEE capsules required for `validate_note`
 * to accept the resulting balance note on the claimer's PXE.
 *
 * The nullified note belongs to the paylink contract; the spend-metadata
 * resolver is derived from `submitContext.paylinkSecret`.
 *
 * Each leaf service (email / direct / twitter / zkpName) builds its own
 * `interaction` with the verifier-specific args, then defers to this helper
 * for the TEE-aware send.
 */
export async function submitPaylinkClaim(args: {
  wallet: ObsidionWallet
  interaction: ContractFunctionInteraction
  recipient: Account
  submitContext: ClaimSubmitContext
  options?: MethodOptions
}): Promise<{
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}> {
  const { wallet, interaction, recipient, submitContext, options } = args

  // Resolve fee payment method (mirrors PaylinkService.createPaylinkContract).
  let feePaymentMethod = options?.sendOptions?.fee?.paymentMethod
  if (!feePaymentMethod) {
    const defaultOpts = await wallet.getDefaultSendOptions(recipient.getAddress())
    feePaymentMethod = defaultOpts?.fee?.paymentMethod
  }

  const resolveSpendMetadata = makePaylinkSpendMetadataResolver(
    submitContext.paylinkSecret,
    submitContext.paylinkInstance,
    submitContext.depositTxHash,
  )

  const tokenContract = await submitContext.tokenService.getTokenContract()
  const teeSigner = submitContext.tokenService.getTokenTeeSigner()

  const { receipt } = await submit(
    {
      wallet,
      node: wallet.node,
      paymentMethod: feePaymentMethod as SponsoredFeePaymentMethod | undefined,
    },
    recipient.getAddress(),
    {
      contract: tokenContract,
      signer: teeSigner,
      operations: [
        {
          kind: "outerCall",
          interaction,
          // Paylink contract owns the nullified note + is the caller of the
          // inner `transfer(paylink -> claimer)` — PXE needs its keys in
          // scope to validate the contract-side spend.
          additionalScopes: [submitContext.paylinkInstance.address],
        },
      ],
      resolveSpendMetadata,
    },
  )

  const resolvedTxHash = receipt.txHash.toString()
  return {
    txHash: Promise.resolve(resolvedTxHash),
    txPromise: Promise.resolve({ txHash: resolvedTxHash, receipt }),
  }
}
