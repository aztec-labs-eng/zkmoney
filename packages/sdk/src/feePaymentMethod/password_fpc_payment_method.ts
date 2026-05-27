import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/foundation/curves/bn254"
import {
  FunctionCall,
  FunctionSelector,
  FunctionType,
  encodeArguments,
  type FunctionAbi,
} from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { GasSettings } from "@aztec/stdlib/gas"
import { ExecutionPayload } from "@aztec/stdlib/tx"

const PASSWORD_FPC_FEE_ENTRYPOINT: FunctionAbi = {
  name: "fee_entrypoint_private",
  functionType: FunctionType.PRIVATE,
  isOnlySelf: false,
  isStatic: false,
  isInitializer: false,
  parameters: [
    {
      name: "max_fee",
      type: { kind: "integer", sign: "unsigned", width: 128 },
      visibility: "private",
    },
    {
      name: "nonce",
      type: { kind: "field" },
      visibility: "private",
    },
    {
      name: "password",
      type: { kind: "string", length: 31 },
      visibility: "private",
    },
  ],
  returnTypes: [],
  errorTypes: {},
}

export class PasswordFPCPaymentMethod implements FeePaymentMethod {
  constructor(
    private password: string,
    private paymentContract: AztecAddress,
    private gasSettings: GasSettings,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const feeLimit = this.gasSettings.getFeeLimit()
    const txNonce = Fr.random()
    const args = encodeArguments(PASSWORD_FPC_FEE_ENTRYPOINT, [
      feeLimit.toBigInt(),
      txNonce,
      this.password,
    ])

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_private",
          to: this.paymentContract,
          selector: await FunctionSelector.fromNameAndParameters(
            PASSWORD_FPC_FEE_ENTRYPOINT.name,
            PASSWORD_FPC_FEE_ENTRYPOINT.parameters,
          ),
          type: FunctionType.PRIVATE,
          hideMsgSender: false,
          args,
          returnTypes: [],
          isStatic: false,
        }),
      ],
      [],
      [],
      [],
      this.paymentContract,
    )
  }

  getAsset(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.paymentContract)
  }

  getGasSettings(): GasSettings | undefined {
    return this.gasSettings
  }
}
