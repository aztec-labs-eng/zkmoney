import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { Wallet } from "@aztec/aztec.js/wallet";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { GasSettings } from "@aztec/stdlib/gas";
import { ExecutionPayload } from "@aztec/stdlib/tx";
/**
 * Holds information about how the fee for a transaction is to be paid.
 */
export declare class PublicFeePaymentMethod implements FeePaymentMethod {
    /**
     * Address which will hold the fee payment.
     */
    protected paymentContract: AztecAddress;
    /**
     * An auth witness provider to authorize fee payments
     */
    protected sender: AztecAddress;
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    protected wallet: Wallet;
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings;
    private assetPromise;
    constructor(
    /**
     * Address which will hold the fee payment.
     */
    paymentContract: AztecAddress, 
    /**
     * An auth witness provider to authorize fee payments
     */
    sender: AztecAddress, 
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    wallet: Wallet, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings: GasSettings);
    /**
     * The asset used to pay the fee.
     * @returns The asset used to pay the fee.
     */
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    /**
     * Creates an execution payload to pay the fee using a public function through an FPC in the desired asset
     * @param gasSettings - The gas settings.
     * @returns An execution payload that contains the required function calls.
     */
    getExecutionPayload(): Promise<ExecutionPayload>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=public_fee_payment_method.d.ts.map