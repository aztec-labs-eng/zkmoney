import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { FunctionCall } from "@aztec/stdlib/abi"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { GasSettings } from "@aztec/stdlib/gas"
import { ProtocolContractAddress } from "@aztec/protocol-contracts"

export class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
  constructor(
    /**
     * Address of the account that will pay the fee
     */
    private sender: AztecAddress,

    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    // console.log(
    //   "[ObsidionFeeJuicePaymentMethod] getExecutionPayload called, sender:",
    //   this.sender.toString(),
    // )
    return new ExecutionPayload(
      [
        {
          name: "fee_entrypoint_private",
          to: this.sender,
          selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [this.gasSettings.getFeeLimit(), Fr.random()],
          returnTypes: [],
        },
      ] as FunctionCall[],
      [],
      [],
    )
  }

  getAsset() {
    return Promise.resolve(ProtocolContractAddress.FeeJuice)
  }

  getFeePayer(): Promise<AztecAddress> {
    // console.log(
    //   "[ObsidionFeeJuicePaymentMethod] getFeePayer called, returning:",
    //   this.sender.toString(),
    // )
    return Promise.resolve(this.sender)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
