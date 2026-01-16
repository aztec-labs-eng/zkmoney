import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { FunctionCall } from "@aztec/stdlib/abi"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"
import { ProtocolContractAddress } from "@aztec/protocol-contracts"

export class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
  constructor(
    /**
     * Address of the account that will pay the fee
     */
    private feePayer: AztecAddress,

    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const feeLimit = this.gasSettings.getFeeLimit()
    const randomNonce = Fr.random()
    const selector = await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)")

    return new ExecutionPayload(
      [
        {
          name: "fee_entrypoint_private",
          to: this.feePayer,
          selector,
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [feeLimit, randomNonce],
          returnTypes: [],
        },
      ] as FunctionCall[],
      [],
      [],
      [],
      this.feePayer,
    )
  }

  getAsset() {
    return Promise.resolve(ProtocolContractAddress.FeeJuice)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.feePayer)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
