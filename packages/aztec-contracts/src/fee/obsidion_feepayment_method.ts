import {
  FunctionType,
  FeePaymentMethod,
  FunctionSelector,
  PXE,
  AztecAddress,
  Fr,
  ProtocolContractAddress,
} from "@aztec/aztec.js"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { GasSettings } from "@aztec/stdlib/gas"
import { FEE_MULTIPLIER } from "../utils/constants.js"

export class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
  constructor(protected sender: AztecAddress, protected pxe: PXE) {}

  getAsset() {
    return Promise.resolve(ProtocolContractAddress.FeeJuice)
  }

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await this.pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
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
