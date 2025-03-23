import { FunctionType } from "@aztec/aztec.js"
import { FeePaymentMethod } from "@aztec/aztec.js"
import { FunctionSelector } from "@aztec/aztec.js"
import { PXE } from "@aztec/aztec.js"
import { AztecAddress } from "@aztec/aztec.js"
import { FunctionCall, ProtocolContractAddress } from "@aztec/aztec.js"
import { Fr } from "@aztec/aztec.js"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { GasSettings } from "@aztec/stdlib/gas"

export class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
  // docs:end:fee_juice_method
  constructor(protected sender: AztecAddress, protected pxe: PXE) {}

  getAsset() {
    return Promise.resolve(ProtocolContractAddress.FeeJuice)
  }

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const gasSettings = GasSettings.default({
      maxFeesPerGas: await this.pxe.getCurrentBaseFees(),
    })
    const maxFee = gasSettings.getFeeLimit()
    const nonce = Fr.random()
    const calls = [
      {
        name: "fee_entrypoint_private",
        to: this.sender,
        selector: await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)"),
        type: FunctionType.PRIVATE,
        isStatic: false,
        args: [maxFee, nonce],
        returnTypes: [],
      },
    ]

    return new ExecutionPayload(calls, [], [])
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.sender)
  }
}
