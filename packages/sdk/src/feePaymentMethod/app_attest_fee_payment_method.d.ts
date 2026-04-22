import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { Fr } from "@aztec/foundation/curves/bn254";
import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { ExecutionPayload } from "@aztec/stdlib/tx";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Fee payment method for the MergeFPC contract (sponsor flow).
 *
 * This FPC verifies a Schnorr approval signature from the backend before
 * paying fees. The signature covers poseidon2(date, tx_index, user_id_hash, tpk_m_hash)
 * with the function selector as domain separator.
 */
export declare class AppAttestFeePaymentMethod implements FeePaymentMethod {
    /**
     * Address of the deployed MergeFPC contract.
     */
    private paymentContract;
    /**
     * Gas settings for fee computation.
     */
    protected gasSettings: GasSettings;
    /**
     * 64-byte Schnorr signature from the backend.
     */
    private signature;
    /**
     * YYYYMMDD integer for the UTC date.
     */
    private date;
    /**
     * 0-based transaction index within the daily window.
     */
    private txIndex;
    /**
     * User ID hash as a Field value.
     */
    private userIdHash;
    /**
     * Optional max fee override. If not provided, uses gas settings fee limit.
     */
    private maxFee?;
    constructor(
    /**
     * Address of the deployed MergeFPC contract.
     */
    paymentContract: AztecAddress, 
    /**
     * Gas settings for fee computation.
     */
    gasSettings: GasSettings, 
    /**
     * 64-byte Schnorr signature from the backend.
     */
    signature: number[], 
    /**
     * YYYYMMDD integer for the UTC date.
     */
    date: number, 
    /**
     * 0-based transaction index within the daily window.
     */
    txIndex: number, 
    /**
     * User ID hash as a Field value.
     */
    userIdHash: Fr, 
    /**
     * Optional max fee override. If not provided, uses gas settings fee limit.
     */
    maxFee?: bigint | undefined);
    getExecutionPayload(): Promise<ExecutionPayload>;
    getAsset(): Promise<AztecAddress>;
    getFeePayer(): Promise<AztecAddress>;
    getGasSettings(): GasSettings | undefined;
}
//# sourceMappingURL=app_attest_fee_payment_method.d.ts.map