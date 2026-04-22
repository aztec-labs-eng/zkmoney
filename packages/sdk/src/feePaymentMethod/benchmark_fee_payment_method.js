import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Minimal fee payment method for benchmarking raw FPC overhead.
 *
 * Calls `fee_entrypoint_benchmark(max_fee)` — no auth, no nullifier,
 * no storage reads. Used to measure the baseline cost of the FPC
 * mechanism itself without any verification overhead.
 */
export class BenchmarkFeePaymentMethod {
    paymentContract;
    gasSettings;
    maxFee;
    constructor(paymentContract, gasSettings, maxFee) {
        this.paymentContract = paymentContract;
        this.gasSettings = gasSettings;
        this.maxFee = maxFee;
    }
    async getExecutionPayload() {
        const feeLimit = this.maxFee !== undefined ? new Fr(this.maxFee) : this.gasSettings.getFeeLimit();
        const selector = await FunctionSelector.fromSignature("fee_entrypoint_benchmark(u128)");
        return new ExecutionPayload([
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
        ], [], [], [], this.paymentContract);
    }
    getAsset() {
        return Promise.resolve(this.paymentContract);
    }
    getFeePayer() {
        return Promise.resolve(this.paymentContract);
    }
    getGasSettings() {
        return this.gasSettings;
    }
}
//# sourceMappingURL=benchmark_fee_payment_method.js.map