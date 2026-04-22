import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Fee payment method for benchmarking FPC with teardown overhead.
 *
 * Calls `fee_entrypoint_benchmark_teardown(max_fee)` — same as benchmark
 * but additionally reads `transaction_fee()` in the teardown phase.
 * Used to measure the cost of teardown gas accounting.
 */
export declare class BenchmarkTeardownFeePaymentMethod implements FeePaymentMethod {
    private paymentContract;
    protected gasSettings: GasSettings;
    private maxFee?;
    constructor(paymentContract: AztecAddress, gasSettings: GasSettings, maxFee?: bigint | undefined);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=benchmark_teardown_fee_payment_method.d.ts.map