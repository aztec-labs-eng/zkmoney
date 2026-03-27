import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi"
import { FunctionType } from "@aztec/stdlib/abi"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { GasSettings } from "@aztec/stdlib/gas"

/**
 * Fee payment method for benchmarking FPC with teardown overhead.
 *
 * Calls `fee_entrypoint_benchmark_teardown(max_fee)` — same as benchmark
 * but additionally reads `transaction_fee()` in the teardown phase.
 * Used to measure the cost of teardown gas accounting.
 */
export class BenchmarkTeardownFeePaymentMethod implements FeePaymentMethod {
  constructor(
    private paymentContract: AztecAddress,
    protected gasSettings: GasSettings,
    private maxFee?: bigint,
  ) {}

  async getExecutionPayload(): Promise<ExecutionPayload> {
    const feeLimit =
      this.maxFee !== undefined ? new Fr(this.maxFee) : this.gasSettings.getFeeLimit()

    const selector = await FunctionSelector.fromSignature(
      "fee_entrypoint_benchmark_teardown(u128)",
    )

    return new ExecutionPayload(
      [
        FunctionCall.from({
          name: "fee_entrypoint_benchmark_teardown",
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
