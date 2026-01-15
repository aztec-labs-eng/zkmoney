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
  ) {
    console.log("[ObsidionFeeJuicePaymentMethod] ═══════════════════════════════════════════")
    console.log("[ObsidionFeeJuicePaymentMethod] Constructor called")
    console.log("[ObsidionFeeJuicePaymentMethod] feePayer:", feePayer.toString())
    console.log(
      "[ObsidionFeeJuicePaymentMethod] gasSettings:",
      gasSettings?.toString?.() ?? "NO_TOSTRING",
    )
    console.log("[ObsidionFeeJuicePaymentMethod] gasSettings type:", typeof gasSettings)
    if (gasSettings) {
      console.log(
        "[ObsidionFeeJuicePaymentMethod] gasSettings.gasLimits:",
        JSON.stringify(gasSettings.gasLimits),
      )
      console.log(
        "[ObsidionFeeJuicePaymentMethod] gasSettings.maxFeesPerGas:",
        gasSettings.maxFeesPerGas?.toString?.() ?? "NO_TOSTRING",
      )
      if (gasSettings.maxFeesPerGas) {
        console.log(
          "[ObsidionFeeJuicePaymentMethod] maxFeesPerGas.feePerDaGas:",
          gasSettings.maxFeesPerGas.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[ObsidionFeeJuicePaymentMethod] maxFeesPerGas.feePerDaGas type:",
          typeof gasSettings.maxFeesPerGas.feePerDaGas,
        )
        console.log(
          "[ObsidionFeeJuicePaymentMethod] maxFeesPerGas.feePerL2Gas:",
          gasSettings.maxFeesPerGas.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
        )
        console.log(
          "[ObsidionFeeJuicePaymentMethod] maxFeesPerGas.feePerL2Gas type:",
          typeof gasSettings.maxFeesPerGas.feePerL2Gas,
        )
      }
    }
    console.log("[ObsidionFeeJuicePaymentMethod] ═══════════════════════════════════════════")
  }

  async getExecutionPayload(): Promise<ExecutionPayload> {
    console.log("[ObsidionFeeJuicePaymentMethod] getExecutionPayload called")
    console.log("[ObsidionFeeJuicePaymentMethod] Computing fee limit...")

    const feeLimit = this.gasSettings.getFeeLimit()
    console.log(
      "[ObsidionFeeJuicePaymentMethod] feeLimit:",
      feeLimit?.toString?.() ?? "NO_TOSTRING",
    )
    console.log("[ObsidionFeeJuicePaymentMethod] feeLimit type:", typeof feeLimit)
    console.log("[ObsidionFeeJuicePaymentMethod] feeLimit === undefined:", feeLimit === undefined)

    const randomNonce = Fr.random()
    console.log("[ObsidionFeeJuicePaymentMethod] randomNonce:", randomNonce.toString())

    const selector = await FunctionSelector.fromSignature("fee_entrypoint_private(u128,Field)")
    console.log("[ObsidionFeeJuicePaymentMethod] selector:", selector.toString())

    const payload = new ExecutionPayload(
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

    console.log("[ObsidionFeeJuicePaymentMethod] ExecutionPayload created")
    return payload
  }

  getAsset() {
    return Promise.resolve(ProtocolContractAddress.FeeJuice)
  }

  getFeePayer(): Promise<AztecAddress> {
    return Promise.resolve(this.feePayer)
  }

  getGasSettings(): GasSettings | undefined {
    console.log("[ObsidionFeeJuicePaymentMethod] getGasSettings called")
    console.log(
      "[ObsidionFeeJuicePaymentMethod] returning gasSettings:",
      this.gasSettings?.toString?.() ?? "NO_TOSTRING",
    )
    return this.gasSettings
  }
}
