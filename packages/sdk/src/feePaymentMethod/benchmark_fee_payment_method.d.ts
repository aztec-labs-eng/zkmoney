import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Minimal fee payment method for benchmarking raw FPC overhead.
 *
 * Calls `fee_entrypoint_benchmark(max_fee)` — no auth, no nullifier,
 * no storage reads. Used to measure the baseline cost of the FPC
 * mechanism itself without any verification overhead.
 */
export declare class BenchmarkFeePaymentMethod implements FeePaymentMethod {
    private paymentContract;
    protected gasSettings: GasSettings;
    private maxFee?;
    constructor(paymentContract: AztecAddress, gasSettings: GasSettings, maxFee?: bigint | undefined);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=benchmark_fee_payment_method.d.ts.map