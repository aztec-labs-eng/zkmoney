import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { GasSettings } from "@aztec/stdlib/gas";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
/**
 * Holds information about how the fee for a transaction is to be paid.
 */
export declare class PrivateFeePaymentMethod implements FeePaymentMethod {
    /**
     * Address which will hold the fee payment.
     */
    private paymentContract;
    /**
     * Address of the account that will pay the fee
     */
    private sender;
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    private wallet;
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings;
    /**
     * If true, the max fee will be set to 1.
     * TODO(#7694): Remove this param once the lacking feature in TXE is implemented.
     */
    private setMaxFeeToOne;
    private assetPromise;
    constructor(
    /**
     * Address which will hold the fee payment.
     */
    paymentContract: AztecAddress, 
    /**
     * Address of the account that will pay the fee
     */
    sender: AztecAddress, 
    /**
     * A wallet to perform the simulation to get the accepted asset
     */
    wallet: BaseWallet, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings: GasSettings, 
    /**
     * If true, the max fee will be set to 1.
     * TODO(#7694): Remove this param once the lacking feature in TXE is implemented.
     */
    setMaxFeeToOne?: boolean);
    /**
     * The asset used to pay the fee.
     * @returns The asset used to pay the fee.
     */
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    /**
     * Creates an execution payload to pay the fee using a private function through an FPC in the desired asset
     * @param gasSettings - The gas settings.
     * @returns An execution payload that contains the required function calls and auth witnesses.
     */
    getExecutionPayload(): Promise<ExecutionPayload>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=private_fee_payment_method.d.ts.map