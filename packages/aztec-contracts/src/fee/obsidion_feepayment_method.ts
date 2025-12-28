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
    private paymentContract: AztecAddress,

    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    return new ExecutionPayload(
      [
        {
          name: "fee_entrypoint_private",
          to: this.paymentContract,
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
      [],
      this.paymentContract, // feePayer
    )
  }

  getAsset(): Promise<AztecAddress> {
    throw new Error("Asset is not required for sponsored fpc.")
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
