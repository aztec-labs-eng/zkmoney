/**
 * The fee payment of the card vault calls on a deployment without the SponsoredFPC: the
 * deployment's own `SponsorFPC` (profile contract `sponsorFPC`), whose `fee_entrypoint_private`
 * makes it the fee payer for any caller. The card services' Vault Manager pays with the same
 * contract on the dev tier (`AZTEC_FEE_PAYMENT=sponsor_fpc` of the card repo).
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { WalletError } from "../../engine/errors"

/** What the payment reads of the node: the fee floor and the gas limit of one transaction. */
export interface SponsorFpcNode {
  getCurrentMinFees(): Promise<GasSettings["maxFeesPerGas"]>
  getNodeInfo(): Promise<{ txsLimits: { gas: { daGas: number; l2Gas: number } } }>
}

export function sponsorFpcFeePaymentMethod(
  fpc: AztecAddress,
  node: SponsorFpcNode,
): FeePaymentMethod {
  return {
    async getExecutionPayload() {
      const [minFees, info] = await Promise.all([node.getCurrentMinFees(), node.getNodeInfo()])
      // The contract does not read the limit; it is the most the transaction could cost.
      const feeLimit = GasSettings.fallback({
        maxFeesPerGas: minFees.mul(2),
        gasLimits: Gas.from(info.txsLimits.gas),
      }).getFeeLimit()
      return new ExecutionPayload(
        [
          FunctionCall.from({
            name: "fee_entrypoint_private",
            to: fpc,
            selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
            type: FunctionType.PRIVATE,
            isStatic: false,
            hideMsgSender: false,
            args: [feeLimit, Fr.random()],
          }),
        ],
        [],
        [],
        [],
        fpc,
      )
    },
    getAsset: () => Promise.reject(new WalletError("invariant", "the SponsorFPC takes no asset")),
    getFeePayer: () => Promise.resolve(fpc),
    getGasSettings: () => undefined,
  }
}
