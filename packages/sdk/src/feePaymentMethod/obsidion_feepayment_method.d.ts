import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
export declare class ObsidionFeeJuicePaymentMethod implements FeePaymentMethod {
    /**
     * Address of the account that will pay the fee
     */
    private feePayer;
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    protected gasSettings: GasSettings;
    constructor(
    /**
     * Address of the account that will pay the fee
     */
    feePayer: AztecAddress, 
    /**
     * Gas settings used to compute the maximum fee the user is willing to pay
     */
    gasSettings: GasSettings);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=obsidion_feepayment_method.d.ts.map