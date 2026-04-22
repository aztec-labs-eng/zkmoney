import { Fr } from "@aztec/foundation/curves/bn254";
import { FunctionCall, FunctionSelector } from "@aztec/stdlib/abi";
import { FunctionType } from "@aztec/stdlib/abi";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Fee payment method for benchmarking FPC with teardown overhead.
 *
 * Calls `fee_entrypoint_benchmark_teardown(max_fee)` — same as benchmark
 * but additionally reads `transaction_fee()` in the teardown phase.
 * Used to measure the cost of teardown gas accounting.
 */
export class BenchmarkTeardownFeePaymentMethod {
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
        const selector = await FunctionSelector.fromSignature("fee_entrypoint_benchmark_teardown(u128)");
        return new ExecutionPayload([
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
//# sourceMappingURL=benchmark_teardown_fee_payment_method.js.map