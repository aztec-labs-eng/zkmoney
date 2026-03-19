import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"

/**
 * Minimal fee payment method for benchmarking raw FPC overhead.
 *
 * Calls `fee_entrypoint_benchmark(max_fee)` — no auth, no nullifier,
 * no storage reads. Used to measure the baseline cost of the FPC
 * mechanism itself without any verification overhead.
 */
export class BenchmarkFeePaymentMethod implements FeePaymentMethod {
  constructor(
    private paymentContract: AztecAddress,
    protected gasSettings: GasSettings,
    private maxFee?: bigint,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const feeLimit =
      this.maxFee !== undefined ? new Fr(this.maxFee) : this.gasSettings.getFeeLimit()

    const selector = await FunctionSelector.fromSignature(
      "fee_entrypoint_benchmark(u128)",
    )

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_benchmark",
          to: this.paymentContract,
          selector,
          type: FunctionType.PRIVATE,
          isStatic: false,
          hideMsgSender: false,
          args: [feeLimit],
          returnTypes: [],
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
